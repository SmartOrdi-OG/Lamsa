import { redis, ensureMonthlyCredit, getClientIp, resolveReferralCode, recordReferral, logError, checkRegistrationRateLimit } from './_db.js';
import { EMAIL_RE, createUser, createSession, setSessionCookie } from './_auth.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  if (!redis) {
    console.error('[auth-register] Upstash Redis not configured');
    return res.status(500).json({ error: 'Database not configured' });
  }

  const { username, email, password, country, ref } = req.body || {};

  if (!username || typeof username !== 'string' || username.trim().length < 2) {
    return res.status(400).json({ error: 'Please enter a valid username' });
  }
  const normalizedEmail = (email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(normalizedEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email' });
  }
  if (!password || typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  const withinLimit = await checkRegistrationRateLimit(getClientIp(req));
  if (!withinLimit) {
    return res.status(429).json({ error: 'Too many accounts created — please try again later' });
  }

  try {
    const result = await createUser({ username: username.trim(), email: normalizedEmail, password, country });
    if (result.error === 'email_taken') {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }
    if (result.error === 'username_taken') {
      return res.status(409).json({ error: 'This username is already taken' });
    }
    const user = result.user;

    const token = await createSession(normalizedEmail);
    setSessionCookie(res, req, token);
    await ensureMonthlyCredit(normalizedEmail, getClientIp(req)); // grant this month's free credit immediately, not lazily on first balance check

    // createUser() above only ever succeeds for a brand-new email, so
    // there's no "returning user replays an old invite link" case to
    // guard against here the way telegram.js has to.
    if (ref) {
      const referrerEmail = await resolveReferralCode(ref);
      if (referrerEmail && referrerEmail !== normalizedEmail) {
        await recordReferral(referrerEmail, normalizedEmail, getClientIp(req));
      }
    }

    console.log('[auth-register] created account for', normalizedEmail);
    return res.status(200).json({ username: user.username, email: user.email });
  } catch (err) {
    console.error('[auth-register] error:', err.message);
    await logError('auth-register', err.message, err.stack);
    return res.status(500).json({ error: 'Registration failed' });
  }
}
