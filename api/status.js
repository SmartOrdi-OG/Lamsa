import { redis, getAllRatings, getRecentErrors, clearErrors, getGenerationCount, getTotalUserCount, saveDesignToHistory, addCredits, setEngineerEntitlement, getEngineerEntitlement, clearDesignHistory, listAllProductIds, getProduct, updateProductLinkStatus, saveProduct, deleteProduct, refundChargedRequest, logError } from './_db.js';
import { requireSessionEmail, EMAIL_RE } from './_auth.js';
import { stripe } from './_stripe.js';

// Best-effort, idempotent (see refundChargedRequest's own claim guard) --
// never let a refund-path error shadow the real error response already
// being sent back to the client for the dead request. Also logs the reason
// to the persisted admin error log (view=errors) -- unlike api/generate.js,
// nothing in this file ever called logError before, so every poll-side
// failure (FAILED/ERROR status, fal.ai call itself erroring) was invisible
// in the admin dashboard, with Vercel's own runtime logs as the only trace.
async function refundOnDeadRequest(requestId, reason) {
  try {
    await logError('status:poll', reason + ' (request_id=' + requestId + ')', '');
  } catch (err) {
    console.error('[api/status] logError failed for', requestId, '-', err.message);
  }
  try {
    const refund = await refundChargedRequest(requestId);
    if (refund) console.log('[api/status] refunded 1 credit to', refund.email, 'for request', requestId, '-', reason, '- new balance:', refund.newBalance);
  } catch (err) {
    console.error('[api/status] refund failed for', requestId, '-', err.message);
  }
}

// Same shape-sniffing the client already does in extractResultImages() —
// duplicated here (not imported, this is a serverless function with no
// shared bundle with the frontend) so the server can see the same final
// image the client is about to render, to save it to history.
function extractResultImages(data) {
  if (!data) return null;
  if (Array.isArray(data.images) && data.images.length) return data.images;
  if (data.image && data.image.url) return [data.image];
  if (data.output && Array.isArray(data.output.images) && data.output.images.length) return data.output.images;
  if (data.response && Array.isArray(data.response.images) && data.response.images.length) return data.response.images;
  if (data.data && Array.isArray(data.data.images) && data.data.images.length) return data.data.images;
  return null;
}

export default async function handler(req, res) {
  // The admin page (lamsa-admin.html) POSTs here rather than to its own API
  // file — unrelated to fal.ai status polling, but Vercel's Hobby plan caps
  // serverless functions at 12 and this project is already at that limit
  // (see api/me.js and api/auth-login.js for the same reasoning). GET stays
  // the existing fal.ai status/result proxy untouched below.
  if (req.method === 'POST') return handleAdmin(req, res);

  // Vercel Cron hits this GET route once a day (see vercel.json's `crons`),
  // identified by its own query param rather than reusing request_id/mode
  // below (which belong to the fal.ai status/result proxy) — same
  // piggyback-on-an-existing-file reasoning as the admin POST branch above.
  if (req.method === 'GET' && req.query.cronAction === 'check_product_links') {
    return handleCheckProductLinks(req, res);
  }

  console.log('[api/status] handler invoked, method:', req.method, 'query:', req.query);

  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const { request_id, mode, model, tool } = req.query;
  if (!request_id) return res.status(400).json({ error: 'request_id is required' });

  // The client gives up waiting after its own poll timeout, independent of
  // whether fal.ai itself ever reports FAILED/ERROR -- credit was already
  // deducted up front at submission (api/generate.js), and until now
  // nothing ever gave it back for a generation the user never got to see.
  // Refund it right here rather than leave it stuck forever; no fal.ai call
  // needed for this, and refundChargedRequest's own claim guard means a
  // later poll that DOES independently see FAILED/ERROR for the same
  // request_id (see below) can't double-refund it.
  if (mode === 'abandon') {
    try {
      try {
        await logError('status:abandon', 'client gave up waiting (request_id=' + request_id + ')', '');
      } catch (logErr) {
        console.error('[api/status] logError failed for', request_id, '-', logErr.message);
      }
      const refund = await refundChargedRequest(request_id);
      if (refund) console.log('[api/status] refunded 1 credit to', refund.email, 'for abandoned request', request_id, '- new balance:', refund.newBalance);
      return res.status(200).json({ ok: true, refunded: !!refund });
    } catch (err) {
      console.error('[api/status] abandon refund failed for', request_id, '-', err.message);
      return res.status(500).json({ error: err.message });
    }
  }

  const FAL_API_KEY = (process.env.FAL_API_KEY || '').trim().replace(/\s+/g, '');
  if (!FAL_API_KEY) {
    console.error('[api/status] FAL_API_KEY not configured');
    return res.status(500).json({ error: 'FAL_API_KEY not configured' });
  }

  // NOTE: the queue's status/result endpoints live under each model's base
  // app path, NOT under the specific sub-route used to submit the job (e.g.
  // fal-ai/flux-pro, not fal-ai/flux-pro/kontext; fal-ai/nano-banana-pro, not
  // fal-ai/nano-banana-pro/edit) — fal.ai's own submit response returns
  // status_url/response_url without the sub-route. Hitting the sub-route
  // path returns an empty 405 body, which used to crash this handler's JSON
  // parsing. `model` picks which app's base to poll; defaults to flux for
  // any caller that predates the two-model comparison feature.
  const APP_BASES = {
    flux: 'https://queue.fal.run/fal-ai/flux-pro/requests/',
    nano: 'https://queue.fal.run/fal-ai/nano-banana-pro/requests/',
    // iris-z's own OpenAPI spec documents its status/result paths as keeping
    // the submit sub-route (speridlabs/iris-z/depth-to-image/requests/...),
    // but that turned out wrong in production: a real GET there came back
    // 405 Method Not Allowed (allow: POST), while the bare app base below
    // (same convention as flux-pro/nano-banana-pro above) came back 401
    // "Authentication is required" with a dummy key -- i.e. a real, routable
    // GET endpoint, just needing the real key this handler already sends.
    // Confirmed with a live, unauthenticated curl against fal.ai directly
    // rather than trusting the spec a second time.
    iris: 'https://queue.fal.run/speridlabs/iris-z/requests/'
  };
  const base = (APP_BASES[model] || APP_BASES.flux) + request_id;
  const url = mode === 'result' ? base : (base + '/status');

  console.log('[api/status] fetching:', url);

  try {
    const falRes = await fetch(url, {
      headers: { 'Authorization': `Key ${FAL_API_KEY}` }
    });

    console.log('[api/status] fal.ai http status:', falRes.status);

    const rawText = await falRes.text();
    let data;
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch (parseErr) {
      console.error('[api/status] non-JSON response from fal.ai:', rawText);
      await refundOnDeadRequest(request_id, 'non-JSON fal.ai response');
      return res.status(502).json({ error: 'Unexpected response from fal.ai', raw: rawText });
    }

    if (!falRes.ok) {
      console.error('[api/status] fal.ai status/result error:', falRes.status, JSON.stringify(data));
      // Include fal.ai's own error body (usually the actual validation
      // message) -- a bare status code sent us chasing a routing bug twice
      // already when the real cause was a body validation error instead.
      await refundOnDeadRequest(request_id, 'fal.ai status/result ' + falRes.status + ' ' + JSON.stringify(data).slice(0, 500));
      return res.status(falRes.status).json({ error: 'Status check failed', details: data });
    }

    console.log('[api/status] fal.ai response:', mode === 'result' ? '(result payload, images: ' + (data.images ? data.images.length : 0) + ')' : JSON.stringify(data));

    // A confirmed FAILED/ERROR from fal.ai itself is just as dead-on-arrival
    // as the plumbing failures above -- same refund, same once-only guard.
    if (mode !== 'result') {
      const jobStatus = (data.status || '').toString().toUpperCase();
      if (jobStatus === 'FAILED' || jobStatus === 'ERROR') {
        await refundOnDeadRequest(request_id, 'fal.ai job status ' + jobStatus);
      }
    }

    // Nano is always the LAST stage of every generation pipeline (the main
    // wizard and Quick Rearrange both poll Flux's own result first, purely
    // to feed it into Nano's refine step; the Inspirations style-reference
    // path calls Nano directly) — so this is the one point that sees every
    // tool's actual final image, without saving the intermediate pre-refine
    // Flux result as a separate (never-shown-as-final) history entry. Saving
    // is best-effort: a guest (no session) or a save failure never affects
    // the response the client is waiting on for the result itself.
    if (mode === 'result' && model === 'nano') {
      const images = extractResultImages(data);
      if (images && images.length && redis) {
        try {
          const email = await requireSessionEmail(req);
          if (email) {
            await saveDesignToHistory(email, {
              imageUrl: images[0].url,
              tool: tool || 'design',
              createdAt: Date.now()
            });
          }
        } catch (err) {
          console.error('[api/status] failed to save design history:', err.message);
        }
      }
    }

    return res.status(200).json(data);

  } catch (err) {
    console.error('[api/status] Status error:', err.message);
    return res.status(500).json({ error: err.message });
  }
}

// Single shared password (ADMIN_PASSWORD env var) rather than a per-user
// login — this is an internal ops page, not a customer-facing account
// system, so there's no session/user to tie it to.
async function handleAdmin(req, res) {
  const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
  if (!ADMIN_PASSWORD) {
    console.error('[api/status admin] ADMIN_PASSWORD not configured');
    return res.status(500).json({ error: 'Admin not configured' });
  }

  const { adminPassword, view } = req.body || {};
  if (adminPassword !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'Wrong password' });
  }

  if (!redis) return res.status(500).json({ error: 'Database not configured' });

  try {
    if (view === 'ratings') {
      const ratings = await getAllRatings();
      const count = ratings.length;
      const sum = ratings.reduce((s, r) => s + (Number(r.rating) || 0), 0);
      const average = count ? Math.round((sum / count) * 100) / 100 : 0;
      return res.status(200).json({ count, average, ratings: ratings.slice(-200).reverse() });
    }

    if (view === 'errors') {
      const errors = await getRecentErrors(200);
      return res.status(200).json({ errors });
    }

    if (view === 'clear_errors') {
      await clearErrors();
      return res.status(200).json({ ok: true });
    }

    // Manual credit grant for support/QA — e.g. topping up the team's own
    // test account after it burns through its credits trying a fix.
    if (view === 'grant_credit') {
      const { targetEmail, amount } = req.body || {};
      const normalizedTarget = (targetEmail || '').trim().toLowerCase();
      if (!EMAIL_RE.test(normalizedTarget)) {
        return res.status(400).json({ error: 'Valid targetEmail required' });
      }
      const amt = parseInt(amount, 10);
      if (!Number.isFinite(amt) || amt === 0) {
        return res.status(400).json({ error: 'amount must be a non-zero integer' });
      }
      const newBalance = await addCredits(normalizedTarget, amt);
      console.log('[api/status admin] granted', amt, 'credit(s) to', normalizedTarget, '-> balance', newBalance);
      return res.status(200).json({ ok: true, email: normalizedTarget, newBalance });
    }

    // Manual history wipe for support/QA — e.g. clearing out test
    // generations from a shared demo/review account before handing its
    // credentials to someone else (App Store reviewer, a new team member).
    if (view === 'clear_user_history') {
      const { targetEmail } = req.body || {};
      const normalizedTarget = (targetEmail || '').trim().toLowerCase();
      if (!EMAIL_RE.test(normalizedTarget)) {
        return res.status(400).json({ error: 'Valid targetEmail required' });
      }
      await clearDesignHistory(normalizedTarget);
      console.log('[api/status admin] cleared design history for', normalizedTarget);
      return res.status(200).json({ ok: true, email: normalizedTarget });
    }

    // Manual Engineers-access grant/revoke for support/QA — e.g. giving the
    // team's own account free access to test the Engineers section without
    // going through a real Stripe checkout. Mirrors the shape
    // stripe-webhook.js writes so hasAccess()/hasEngineerAccess() checks
    // elsewhere treat it identically to a real paid subscription.
    if (view === 'grant_engineer') {
      const { targetEmail } = req.body || {};
      const normalizedTarget = (targetEmail || '').trim().toLowerCase();
      if (!EMAIL_RE.test(normalizedTarget)) {
        return res.status(400).json({ error: 'Valid targetEmail required' });
      }
      await setEngineerEntitlement(normalizedTarget, {
        email: normalizedTarget, plan: 'annual', status: 'active',
        subscriptionId: null, customerId: null,
        currentPeriodEnd: null, trialEnd: null,
        manualGrant: true, grantedAt: Date.now()
      });
      console.log('[api/status admin] manually granted Engineers access to', normalizedTarget);
      return res.status(200).json({ ok: true, email: normalizedTarget });
    }

    if (view === 'revoke_engineer') {
      const { targetEmail } = req.body || {};
      const normalizedTarget = (targetEmail || '').trim().toLowerCase();
      if (!EMAIL_RE.test(normalizedTarget)) {
        return res.status(400).json({ error: 'Valid targetEmail required' });
      }
      const existing = await getEngineerEntitlement(normalizedTarget);
      await setEngineerEntitlement(normalizedTarget, {
        ...(existing || { email: normalizedTarget, plan: 'annual' }),
        status: 'canceled', revokedAt: Date.now()
      });
      console.log('[api/status admin] manually revoked Engineers access for', normalizedTarget);
      return res.status(200).json({ ok: true, email: normalizedTarget });
    }

    // Shopping catalog management — the admin page's "Shopping" tab. There's
    // no separate serverless file for this (same 12-function cap reasoning
    // as everything else in this handler); saveProduct/deleteProduct do all
    // the real work (normalization, indexing), this just validates input.
    if (view === 'products') {
      const ids = await listAllProductIds();
      const products = (await Promise.all(ids.map((id) => getProduct(id)))).filter(Boolean);
      products.sort((a, b) => (a.category || '').localeCompare(b.category || '') || (a.country || '').localeCompare(b.country || ''));
      return res.status(200).json({ products });
    }

    if (view === 'upsert_product') {
      const { product } = req.body || {};
      if (!product || typeof product !== 'object') return res.status(400).json({ error: 'product object is required' });
      const required = ['category', 'country', 'name_en', 'product_url'];
      const missing = required.filter((k) => !product[k]);
      if (missing.length) return res.status(400).json({ error: 'Missing required field(s): ' + missing.join(', ') });
      const saved = await saveProduct(product);
      return res.status(200).json({ ok: true, product: saved });
    }

    if (view === 'delete_product') {
      const { id } = req.body || {};
      if (!id) return res.status(400).json({ error: 'id is required' });
      const ok = await deleteProduct(id);
      return res.status(200).json({ ok });
    }

    // One-off/idempotent seeding of a handful of clearly-marked placeholder
    // products so the shopping-suggestions pipeline (api/generate.js's
    // shop_suggestions action) can be exercised end-to-end before any real
    // product data exists. Safe to call more than once — saveProduct upserts
    // by id, so re-running just overwrites the same placeholder records.
    if (view === 'seed_placeholder_catalog') {
      const seeded = await seedPlaceholderCatalog();
      return res.status(200).json({ ok: true, count: seeded.length, products: seeded });
    }

    if (view === 'config') {
      const checks = await Promise.all([
        checkDatabase(),
        checkFal(),
        checkStripe(),
        checkStripeWebhook(),
        checkResend(),
        checkTelegram()
      ]);
      return res.status(200).json({
        totalGenerations: await getGenerationCount(),
        totalUsers: await getTotalUserCount(),
        commit: (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) || null,
        allOk: checks.every((c) => c.ok),
        checks
      });
    }

    return res.status(400).json({ error: 'Unknown view' });
  } catch (err) {
    console.error('[api/status admin] error:', err.message);
    return res.status(500).json({ error: err.message });
  }
}

// Fixed ids (not crypto.randomUUID()) so re-running this is a true no-op
// upsert instead of accumulating duplicate placeholder rows on every call.
// `store: 'PLACEHOLDER'` and the example.com links make these impossible to
// mistake for real product data in the admin page or the shopping panel.
const PLACEHOLDER_PRODUCTS = [
  { id: 'placeholder-sofa-ae', category: 'sofa', color: 'beige', style: 'modern', name_ar: 'كنبة (بيانات تجريبية)', name_en: 'Sofa (placeholder)', price: 1499, currency: 'AED', country: 'AE' },
  { id: 'placeholder-sofa-sa', category: 'sofa', color: 'beige', style: 'modern', name_ar: 'كنبة (بيانات تجريبية)', name_en: 'Sofa (placeholder)', price: 1499, currency: 'SAR', country: 'SA' },
  { id: 'placeholder-coffee-table-ae', category: 'coffee_table', color: 'brown', style: 'scandinavian', name_ar: 'طاولة قهوة (بيانات تجريبية)', name_en: 'Coffee table (placeholder)', price: 349, currency: 'AED', country: 'AE' },
  { id: 'placeholder-bed-sa', category: 'bed', color: 'white', style: 'minimalist', name_ar: 'سرير (بيانات تجريبية)', name_en: 'Bed (placeholder)', price: 2199, currency: 'SAR', country: 'SA' },
  { id: 'placeholder-lamp-eu', category: 'lamp', color: 'black', style: 'industrial', name_ar: 'مصباح (بيانات تجريبية)', name_en: 'Lamp (placeholder)', price: 59, currency: 'EUR', country: 'EU' }
];

async function seedPlaceholderCatalog() {
  const saved = [];
  for (const p of PLACEHOLDER_PRODUCTS) {
    const record = await saveProduct({
      ...p,
      store: 'PLACEHOLDER',
      image_url: 'https://example.com/placeholder/' + p.id + '.jpg',
      product_url: 'https://example.com/placeholder/' + p.id,
      affiliate_url: null,
      active: true,
      last_checked: null
    });
    saved.push(record);
  }
  return saved;
}

// Run daily by Vercel Cron (vercel.json). Vercel injects
// `Authorization: Bearer <CRON_SECRET>` on cron-triggered requests when
// CRON_SECRET is set — checked here the same way ADMIN_PASSWORD gates the
// admin POST branch above, so this route can't be hit by anyone who doesn't
// already have that secret.
async function handleCheckProductLinks(req, res) {
  const CRON_SECRET = process.env.CRON_SECRET;
  if (!CRON_SECRET) {
    console.error('[api/status cron] CRON_SECRET not configured');
    return res.status(500).json({ error: 'Cron not configured' });
  }
  const authHeader = req.headers.authorization || '';
  if (authHeader !== 'Bearer ' + CRON_SECRET) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  if (!redis) return res.status(500).json({ error: 'Database not configured' });

  try {
    const ids = await listAllProductIds();
    let checked = 0;
    let markedInactive = 0;

    for (const id of ids) {
      const product = await getProduct(id);
      if (!product || !product.product_url) continue;
      checked++;

      let isLive = false;
      try {
        // A plain fetch() with no headers reads as a bot to several real
        // retailers (IKEA included — confirmed by hand: a HEAD request from
        // this function came back non-ok for pages that load fine in an
        // actual browser) and gets blocked regardless of whether the page
        // is actually live, which would silently mark good links inactive.
        // A GET with a normal browser User-Agent/Accept is what a real
        // shopper's request looks like, so it's the honest way to ask "is
        // this reachable", not evasion of anything.
        const r = await fetch(product.product_url, {
          method: 'GET',
          redirect: 'follow',
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
          }
        });
        isLive = r.ok;
      } catch (err) {
        isLive = false;
      }

      if (isLive !== (product.active !== false)) {
        await updateProductLinkStatus(id, isLive);
        if (!isLive) markedInactive++;
      } else {
        // Still bump last_checked even when nothing changed, so the admin
        // page can show when a healthy link was last verified.
        await updateProductLinkStatus(id, product.active !== false);
      }
    }

    console.log('[api/status cron] checked', checked, 'product link(s),', markedInactive, 'newly marked inactive');
    return res.status(200).json({ ok: true, checked, markedInactive });
  } catch (err) {
    console.error('[api/status cron] check-product-links failed:', err.message);
    return res.status(500).json({ error: err.message });
  }
}

// Each check below is intentionally either a real live call (cheap/free
// ones: Redis, Telegram's getMe, Stripe's balance read) or a presence-only
// check (fal.ai and Resend, where even a minimal real call costs money or
// sends an actual email) — labeled accordingly so the admin page is honest
// about what was actually verified.
async function checkDatabase() {
  if (!redis) return { key: 'database', label: 'Database (Redis)', ok: false, detail: 'not configured' };
  try {
    const probeKey = 'lamsa:admin:healthcheck';
    const value = Date.now().toString();
    await redis.set(probeKey, value, { ex: 10 });
    const readBack = await redis.get(probeKey);
    const ok = String(readBack) === value;
    return { key: 'database', label: 'Database (Redis)', ok, detail: ok ? 'write and read back succeeded' : 'write/read mismatch' };
  } catch (err) {
    return { key: 'database', label: 'Database (Redis)', ok: false, detail: err.message };
  }
}

function checkFal() {
  const ok = !!process.env.FAL_API_KEY;
  return { key: 'fal', label: 'AI generation (fal.ai)', ok, detail: ok ? 'set (not called — a test call costs credit)' : 'missing' };
}

async function checkStripe() {
  if (!stripe) return { key: 'stripe', label: 'Payment (Stripe)', ok: false, detail: 'STRIPE_SECRET_KEY missing' };
  try {
    const balance = await stripe.balance.retrieve();
    const mode = (balance.livemode === false) ? 'test mode' : 'live mode';
    return { key: 'stripe', label: 'Payment (Stripe)', ok: true, detail: mode + ', key authenticates' };
  } catch (err) {
    return { key: 'stripe', label: 'Payment (Stripe)', ok: false, detail: err.message };
  }
}

function checkStripeWebhook() {
  const ok = !!(process.env.STRIPE_WEBHOOK_SECRET || '').trim();
  return { key: 'stripe-webhook', label: 'Payment webhook secret', ok, detail: ok ? 'set' : 'missing' };
}

function checkResend() {
  const ok = !!process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  return {
    key: 'resend',
    label: 'Password reset email (Resend)',
    ok,
    detail: ok ? ('set, sends from ' + (from || 'the Resend default address') + ' (not called — a test call sends a real email)') : 'missing'
  };
}

async function checkTelegram() {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!token) return { key: 'telegram', label: 'Telegram login', ok: false, detail: 'TELEGRAM_BOT_TOKEN missing' };
  try {
    const res = await fetch('https://api.telegram.org/bot' + token + '/getMe');
    const data = await res.json();
    if (!data.ok) return { key: 'telegram', label: 'Telegram login', ok: false, detail: 'getMe rejected the token' };
    return { key: 'telegram', label: 'Telegram login', ok: true, detail: 'bot @' + data.result.username + ' reachable' };
  } catch (err) {
    return { key: 'telegram', label: 'Telegram login', ok: false, detail: err.message };
  }
}
