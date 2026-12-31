import crypto from 'crypto';
import { Redis } from '@upstash/redis';

// Vercel's own KV product was sunset in favor of the Marketplace Upstash
// integration, which can inject either naming depending on how it was
// provisioned — support both instead of guessing wrong.
const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

export const redis = (REDIS_URL && REDIS_TOKEN) ? new Redis({ url: REDIS_URL, token: REDIS_TOKEN }) : null;

function creditsKey(email) {
  return 'lamsa:credits:' + email.trim().toLowerCase();
}

function freeCreditIpKey(ip) {
  return 'lamsa:free-credit-ip:' + ip;
}
function freeCreditEligibleKey(email) {
  return 'lamsa:free-credit-eligible:' + email.trim().toLowerCase();
}
function freeCreditMonthKey(email) {
  return 'lamsa:free-credit-month:' + email.trim().toLowerCase();
}
function currentMonthStamp() {
  return new Date().toISOString().slice(0, 7); // "YYYY-MM", UTC
}

// Vercel puts the original client address first in X-Forwarded-For (a
// comma-separated proxy chain); the connection's own remoteAddress is
// Vercel's edge, not the visitor, so it's only a fallback for local dev.
export function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return (Array.isArray(fwd) ? fwd[0] : fwd).split(',')[0].trim();
  return req.socket?.remoteAddress || null;
}

// Shared by every fixed-window rate limit below: increments `key`, arming
// its expiry only on the first hit of a fresh window, and returns the new
// count for the caller to compare against its own cap.
async function incrWithWindow(key, windowSeconds) {
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, windowSeconds);
  return count;
}

const LOGIN_RATE_LIMIT_WINDOW_SECONDS = 15 * 60;
const LOGIN_RATE_LIMIT_MAX_PER_IP = 20;
const LOGIN_RATE_LIMIT_MAX_PER_EMAIL = 10;

function loginAttemptsIpKey(ip) {
  return 'lamsa:login-attempts:ip:' + ip;
}
function loginAttemptsEmailKey(email) {
  return 'lamsa:login-attempts:email:' + email.trim().toLowerCase();
}

// Brute-force guard for the password check in auth-login.js (plain login
// and the password-verified account-delete action share this). Two
// independent fixed-window counters — one per IP, one per target email —
// so neither a single IP hammering many accounts nor many IPs hammering one
// account can bypass the other's limit. Both counters increment on every
// attempt, not just failures, and simply expire on their own rather than
// being reset on success, to keep this simple — a legitimate user mistyping
// their password a few times in a row stays well under either limit.
// Fails open (allows the attempt) if `ip` is unavailable, same policy as
// every other gate in this file.
export async function checkLoginRateLimit(ip, email) {
  const emailCount = await incrWithWindow(loginAttemptsEmailKey(email), LOGIN_RATE_LIMIT_WINDOW_SECONDS);
  if (emailCount > LOGIN_RATE_LIMIT_MAX_PER_EMAIL) return false;

  if (ip) {
    const ipCount = await incrWithWindow(loginAttemptsIpKey(ip), LOGIN_RATE_LIMIT_WINDOW_SECONDS);
    if (ipCount > LOGIN_RATE_LIMIT_MAX_PER_IP) return false;
  }

  return true;
}

const RESET_RATE_LIMIT_WINDOW_SECONDS = 15 * 60;
const RESET_RATE_LIMIT_MAX_PER_IP = 10;
const RESET_RATE_LIMIT_MAX_PER_EMAIL = 3;

function resetAttemptsIpKey(ip) {
  return 'lamsa:reset-attempts:ip:' + ip;
}
function resetAttemptsEmailKey(email) {
  return 'lamsa:reset-attempts:email:' + email.trim().toLowerCase();
}

// Same two-counter shape as checkLoginRateLimit, guarding
// handleRequestReset in auth-login.js instead — without it, requesting a
// password reset (which sends an email) could be called over and over for
// one target, bombing their inbox, or sprayed across many targets from one
// IP to run up the mail-sending bill. A real user asking for a few resets
// in a row (e.g. after not finding the first email) stays well under the
// per-email cap. Fails open on the IP half with no IP available, same as
// every other gate here.
export async function checkPasswordResetRateLimit(ip, email) {
  const emailCount = await incrWithWindow(resetAttemptsEmailKey(email), RESET_RATE_LIMIT_WINDOW_SECONDS);
  if (emailCount > RESET_RATE_LIMIT_MAX_PER_EMAIL) return false;

  if (ip) {
    const ipCount = await incrWithWindow(resetAttemptsIpKey(ip), RESET_RATE_LIMIT_WINDOW_SECONDS);
    if (ipCount > RESET_RATE_LIMIT_MAX_PER_IP) return false;
  }

  return true;
}

const REGISTER_RATE_LIMIT_WINDOW_SECONDS = 60 * 60;
const REGISTER_RATE_LIMIT_MAX_PER_IP = 5;

function registerAttemptsIpKey(ip) {
  return 'lamsa:register-attempts:ip:' + ip;
}

// Guards auth-register.js: unlike login/reset, a new signup's email is by
// definition one this IP has never used before, so there's no per-email
// counter to pair this with — only the IP half makes sense here. Without
// it, a script could create accounts endlessly from one IP and walk away
// with a free monthly credit (ensureMonthlyCredit runs right after every
// registration) for each one. Fails open with no IP available, same as
// every other gate here.
export async function checkRegistrationRateLimit(ip) {
  if (!ip) return true;
  const ipCount = await incrWithWindow(registerAttemptsIpKey(ip), REGISTER_RATE_LIMIT_WINDOW_SECONDS);
  return ipCount <= REGISTER_RATE_LIMIT_MAX_PER_IP;
}

// There's no index Set of every registered account (createUser just writes
// lamsa:user:<email> directly), so this is the only way to count them —
// SCAN is the non-blocking, production-safe alternative to KEYS, paging
// through the keyspace with a cursor until it loops back to "0".
export async function getTotalUserCount() {
  let cursor = '0';
  let count = 0;
  do {
    const [nextCursor, keys] = await redis.scan(cursor, { match: 'lamsa:user:*', count: 200 });
    count += keys.length;
    cursor = nextCursor;
  } while (cursor !== '0');
  return count;
}

export async function getCredits(email) {
  const val = await redis.get(creditsKey(email));
  if (val === null || val === undefined) return 0;
  return typeof val === 'number' ? val : parseInt(val, 10) || 0;
}

// Replaces the old one-time "3 free credits at signup" with a recurring
// "1 free credit every calendar month" allowance — called on every balance
// check/generation (same call sites the one-time version had), so it's
// naturally idempotent within a month rather than needing its own cron.
//
// Eligibility is decided once, the first time an account is ever seen
// (freeCreditEligibleKey), and then never re-derived — an account that's
// eligible stays eligible every month after; one that isn't stays blocked
// forever, not just for its first grant. That first-time decision is the
// same IP gate the one-time version used: the first brand-new account
// from a given IP is eligible, every other brand-new account from that
// same IP never gets this allowance at all — otherwise "sign up again
// with another email" would just re-mint a free credit every month
// instead of only once. Not a perfect fingerprint (carrier-grade NAT
// means several real phones can legitimately share one public IP) — it
// raises the cost of multi-accounting without claiming to eliminate it.
// `ip` is optional (callers that can't determine one pass undefined) and
// fails open — a brand-new account with no IP available is eligible.
//
// Once eligibility is settled, freeCreditMonthKey tracks the last month
// this account was actually topped up, so a repeat call later the same
// month is a no-op and the 1 credit is only ever added once per month.
// Returns the current (possibly newly-topped-up) balance.
export async function ensureMonthlyCredit(email, ip) {
  const eligKey = freeCreditEligibleKey(email);
  let eligible = await redis.get(eligKey);
  if (eligible === null || eligible === undefined) {
    if (ip) {
      const claimed = await redis.set(freeCreditIpKey(ip), email, { nx: true });
      eligible = (claimed === 'OK' || claimed === true) ? '1' : '0';
    } else {
      eligible = '1';
    }
    await redis.set(eligKey, eligible);
  }
  if (eligible !== '1') return getCredits(email);

  const monthKey = freeCreditMonthKey(email);
  const month = currentMonthStamp();
  const grantedMonth = await redis.get(monthKey);
  if (grantedMonth !== month) {
    await addCredits(email, 1);
    await redis.set(monthKey, month);
  }
  return getCredits(email);
}

export async function addCredits(email, amount) {
  return redis.incrby(creditsKey(email), amount);
}

function chargedRequestKey(requestId) {
  return 'lamsa:charged-request:' + requestId;
}

// Tags a fal.ai request_id as "this is the one submission a credit was
// actually charged for" right after a successful deductCredit+submitToFal,
// so api/status.js can refund it exactly once if the generation never
// completes. The refine/verify-retry stages that follow a successful first
// stage are uncharged (see the "no credit deducted here" comments in
// api/generate.js) and must never call this, so their own failures can't
// trigger a refund that was never owed. 30 min is generous past the
// client's own ~2-minute poll timeout, in case fal.ai's queue is just slow
// rather than actually stuck.
export async function markChargedRequest(requestId, email) {
  await redis.set(chargedRequestKey(requestId), email, { ex: 30 * 60 });
}

// Refunds the credit charged for requestId at most once. Two callers can
// race to refund the same dead request (the client's own give-up timeout
// firing at the same moment api/status independently sees FAILED/ERROR) --
// the SETNX claim marker, same pattern as ensureMonthlyCredit's "only once"
// guard above, makes sure only the first one actually credits the account.
// Returns null if this request_id was never charged, or was already
// refunded/claimed.
export async function refundChargedRequest(requestId) {
  const chargeKey = chargedRequestKey(requestId);
  const email = await redis.get(chargeKey);
  if (!email) return null;
  const claimed = await redis.set('lamsa:refund-claimed:' + requestId, '1', { nx: true, ex: 30 * 60 });
  if (claimed !== 'OK' && claimed !== true) return null;
  await redis.del(chargeKey);
  const newBalance = await addCredits(email, 1);
  return { email, newBalance };
}

// In-app rating (1-5 stars, shown once per device after a successful
// generation). Appended to a single list rather than keyed per-user —
// there's no need to look one up by email, only to read them all back for
// review, and a user re-rating (a fresh device/browser) just adds another
// entry rather than needing an upsert.
export async function addRating(email, rating, comment) {
  const entry = JSON.stringify({
    email,
    rating,
    comment: (comment || '').slice(0, 500),
    at: new Date().toISOString()
  });
  await redis.rpush('lamsa:ratings', entry);
}

// The Upstash REST client auto-parses values that look like JSON on read,
// so a list entry written as a JSON string can come back either as that
// string or already as an object depending on SDK version — this normalizes
// either shape instead of assuming one.
function parseListEntry(entry) {
  if (entry && typeof entry === 'object') return entry;
  try { return JSON.parse(entry); } catch (e) { return null; }
}

export async function getAllRatings() {
  const raw = await redis.lrange('lamsa:ratings', 0, -1);
  return raw.map(parseListEntry).filter(Boolean);
}

const ERRORS_KEY = 'lamsa:errors';
const MAX_DISTINCT_ERRORS = 300; // guards against unbounded growth from errors with highly variable messages

// Best-effort error log for the admin page — every API handler's catch
// block calls this alongside its existing console.error so failures are
// visible without digging through Vercel's own runtime logs. Stored as a
// hash keyed by a fingerprint of (source + message) rather than a plain
// list, so the same recurring failure (e.g. fal.ai down) collapses into one
// row with a "happened Nx" count instead of flooding the admin page with
// hundreds of near-identical entries. A logging failure here is swallowed
// rather than replacing the real error response the caller was already
// about to send.
function fingerprint(source, message) {
  return crypto.createHash('sha1').update(source + '|' + String(message).slice(0, 120)).digest('hex').slice(0, 7);
}

export async function logError(source, message, stack) {
  if (!redis) return;
  try {
    const fp = fingerprint(source, message);
    const key = ERRORS_KEY + ':' + fp;
    const existing = await redis.get(key);
    const now = new Date().toISOString();
    const entry = existing
      ? { ...existing, count: (existing.count || 1) + 1, lastAt: now }
      : {
          id: fp,
          source,
          message: String(message).slice(0, 500),
          stack: stack ? String(stack).slice(0, 2000) : null,
          count: 1,
          firstAt: now,
          lastAt: now
        };
    await redis.set(key, entry);
    await redis.zadd(ERRORS_KEY + ':index', { score: Date.now(), member: fp });
    // Trim the index (and the distinct-error hashes it no longer references)
    // once the number of distinct fingerprints grows past the cap, oldest
    // first — a safety net against unbounded key growth, not a normal path.
    const total = await redis.zcard(ERRORS_KEY + ':index');
    if (total > MAX_DISTINCT_ERRORS) {
      const stale = await redis.zrange(ERRORS_KEY + ':index', 0, total - MAX_DISTINCT_ERRORS - 1);
      if (stale.length) {
        await redis.zrem(ERRORS_KEY + ':index', ...stale);
        await redis.del(...stale.map((id) => ERRORS_KEY + ':' + id));
      }
    }
  } catch (e) {
    // logging is never allowed to break the caller's actual error response
  }
}

export async function getRecentErrors(limit = 200) {
  const ids = await redis.zrange(ERRORS_KEY + ':index', 0, -1, { rev: true });
  const capped = ids.slice(0, limit);
  if (!capped.length) return [];
  const entries = await Promise.all(capped.map((id) => redis.get(ERRORS_KEY + ':' + id)));
  return entries.filter(Boolean);
}

export async function clearErrors() {
  const ids = await redis.zrange(ERRORS_KEY + ':index', 0, -1);
  if (ids.length) await redis.del(...ids.map((id) => ERRORS_KEY + ':' + id));
  await redis.del(ERRORS_KEY + ':index');
}

// Atomically decrements by 1 only if the balance is > 0. Returns the new
// balance, or null if there were no credits to spend.
const DEDUCT_SCRIPT = `
local key = KEYS[1]
local balance = tonumber(redis.call('GET', key) or '0')
if balance <= 0 then
  return -1
end
return redis.call('DECRBY', key, 1)
`;

export async function deductCredit(email) {
  const result = await redis.eval(DEDUCT_SCRIPT, [creditsKey(email)], []);
  return result === -1 ? null : result;
}

// Site-wide running total of AI generations actually submitted to fal.ai
// (Flux + Nano, across the main designer, refine stage, and the
// Inspirations Gallery style-reference stage) — incremented once per
// successful submission, right alongside the credit deduction it belongs
// to. Started fresh from whenever this was added, so it doesn't cover
// generations made before.
const GENERATIONS_TOTAL_KEY = 'lamsa:stats:generations_total';

export async function incrementGenerationCount(by = 1) {
  await redis.incrby(GENERATIONS_TOTAL_KEY, by);
}

export async function getGenerationCount() {
  const val = await redis.get(GENERATIONS_TOTAL_KEY);
  return typeof val === 'number' ? val : parseInt(val, 10) || 0;
}

function historyKey(email) {
  return 'lamsa:history:' + email.trim().toLowerCase();
}

const MAX_HISTORY_ITEMS = 60;

// Called from api/status.js the moment a generation's final (Nano-refined)
// result comes back — the one place the server actually sees the finished
// image URL. Newest first (lpush), capped so one very active user's list
// can't grow unbounded.
export async function saveDesignToHistory(email, entry) {
  const key = historyKey(email);
  await redis.lpush(key, JSON.stringify(entry));
  await redis.ltrim(key, 0, MAX_HISTORY_ITEMS - 1);
}

export async function getDesignHistory(email, limit = MAX_HISTORY_ITEMS) {
  const key = historyKey(email);
  const raw = await redis.lrange(key, 0, limit - 1);
  return raw.map(parseListEntry).filter(Boolean);
}

export async function clearDesignHistory(email) {
  return redis.del(historyKey(email));
}

// Idempotency guard for Stripe webhook retries — the first call for a given
// event id succeeds (returns true), duplicate deliveries return false.
export async function markEventProcessed(eventId) {
  const ok = await redis.set('lamsa:stripe_event:' + eventId, '1', { nx: true, ex: 60 * 60 * 24 * 30 });
  return ok === 'OK' || ok === true;
}

function subscriptionKey(email) {
  return 'lamsa:subscription:' + email.trim().toLowerCase();
}

// One subscription record per email (not per Stripe subscription id) —
// a given user is only ever meant to have one plan active at a time, so
// create-checkout-session.js can check this before starting a second
// recurring charge, and the webhook just overwrites it wholesale on every
// lifecycle event rather than merging partial updates.
export async function setUserSubscription(email, data) {
  await redis.set(subscriptionKey(email), data);
}

export async function getUserSubscription(email) {
  return redis.get(subscriptionKey(email));
}

function engineerKey(email) {
  return 'lamsa:engineer:' + email.trim().toLowerCase();
}

// Deliberately a separate key from subscriptionKey() above — a user can
// hold a regular credits subscription and Engineers access at the same
// time, so the two must never share or overwrite one record.
export async function setEngineerEntitlement(email, data) {
  await redis.set(engineerKey(email), data);
}

export async function getEngineerEntitlement(email) {
  return redis.get(engineerKey(email));
}

// A project is always stored under its OWNER's email, even once it has
// collaborators on it — "ownerEmail" below is that fixed identity, not
// necessarily the current requester (see api/me.js for the access check
// that lets a collaborator read/write a project they don't own).
function engineerProjectKey(ownerEmail, projectId) {
  return 'lamsa:engineer:project:' + ownerEmail.trim().toLowerCase() + ':' + projectId;
}

function engineerProjectIndexKey(ownerEmail) {
  return 'lamsa:engineer:projects:' + ownerEmail.trim().toLowerCase();
}

// Reverse index: projects shared WITH a given collaborator — each member
// is a "ownerEmail|projectId" composite string, which is also exactly
// what's needed to resolve the real storage key back out, so there's no
// second lookup required once an entry is found here.
function engineerSharedWithKey(collaboratorEmail) {
  return 'lamsa:engineer:shared_with:' + collaboratorEmail.trim().toLowerCase();
}

function sharedWithEntry(ownerEmail, projectId) {
  return ownerEmail.trim().toLowerCase() + '|' + projectId;
}

function engineerProjectVersionsKey(ownerEmail, projectId) {
  return 'lamsa:engineer:project_versions:' + ownerEmail.trim().toLowerCase() + ':' + projectId;
}

// How many past saves are kept per project, in a plain Redis List
// (newest first) — bounded so a long-lived, frequently-saved project
// can't grow its version history without limit, same cost-conscious
// spirit as MAX_ENGINEER_PROJECT_BYTES in api/me.js. Not configurable
// per project; older saves past this are simply gone.
const MAX_ENGINEER_PROJECT_VERSIONS = 20;

// One denormalized JSON blob per project (rooms carry their own embedded
// openings/furniture, see engineers-app's data model) plus a per-user Set
// of project ids for cheap listing without scanning. The blob also carries
// its own `collaborators` (lowercase emails, empty array if never shared)
// and `lastEditedBy` — the actual authorization check against
// `collaborators` happens in api/me.js, not here; this file only stores.
//
// previousBlob (optional): the blob this save is about to overwrite, if
// the caller already has it in hand (api/me.js always fetches it anyway,
// to carry `collaborators` forward on a save) — pushed onto the
// project's version-history list first, so a save never destroys the
// state it replaced. Omitted on a brand-new project's very first save,
// since there's nothing yet to keep a history of.
export async function saveEngineerProject(ownerEmail, projectId, project, previousBlob) {
  if (previousBlob) {
    const versionsKey = engineerProjectVersionsKey(ownerEmail, projectId);
    await redis.lpush(versionsKey, {
      project: previousBlob.project,
      updatedAt: previousBlob.updatedAt,
      lastEditedBy: previousBlob.lastEditedBy || null,
    });
    await redis.ltrim(versionsKey, 0, MAX_ENGINEER_PROJECT_VERSIONS - 1);
  }
  await redis.sadd(engineerProjectIndexKey(ownerEmail), projectId);
  await redis.set(engineerProjectKey(ownerEmail, projectId), project);
}

export async function getEngineerProject(ownerEmail, projectId) {
  return redis.get(engineerProjectKey(ownerEmail, projectId));
}

// Lightweight listing (timestamp + who saved it, not the full project
// payload — that's only fetched for the one version actually restored,
// via getEngineerProjectVersion) so showing the history list stays cheap
// even though each entry can be up to ~500KB in storage.
export async function listEngineerProjectVersions(ownerEmail, projectId) {
  const entries = await redis.lrange(engineerProjectVersionsKey(ownerEmail, projectId), 0, MAX_ENGINEER_PROJECT_VERSIONS - 1);
  return entries.map((v, index) => ({ index, updatedAt: v.updatedAt, lastEditedBy: v.lastEditedBy || null }));
}

export async function getEngineerProjectVersion(ownerEmail, projectId, index) {
  return redis.lindex(engineerProjectVersionsKey(ownerEmail, projectId), index);
}

// Cleans up every collaborator's reverse-index entry too, so deleting a
// shared project doesn't leave `lamsa:engineer:shared_with:<collaborator>`
// pointing at a now-missing project (listSharedEngineerProjects already
// tolerates a stale entry by dropping it, but there's no reason to leave
// one lying around when we're already here with the blob in hand). Also
// drops the project's version history — nothing should reference it
// once the live project itself is gone.
export async function deleteEngineerProject(ownerEmail, projectId) {
  const blob = await redis.get(engineerProjectKey(ownerEmail, projectId));
  const collaborators = (blob && blob.collaborators) || [];
  await Promise.all(collaborators.map((c) => redis.srem(engineerSharedWithKey(c), sharedWithEntry(ownerEmail, projectId))));
  await redis.srem(engineerProjectIndexKey(ownerEmail), projectId);
  await redis.del(engineerProjectKey(ownerEmail, projectId));
  await redis.del(engineerProjectVersionsKey(ownerEmail, projectId));
}

// Adds (or no-ops if already present) a collaborator on a project — both
// sides: the project's own `collaborators` list (so a single GET of the
// project already has everything needed for an access check) and the
// collaborator's reverse index (so they can find it when listing their
// own projects without already knowing the owner's email/project id).
// Returns the updated blob, or null if the project doesn't exist.
export async function addEngineerCollaborator(ownerEmail, projectId, collaboratorEmail) {
  const key = engineerProjectKey(ownerEmail, projectId);
  const blob = await redis.get(key);
  if (!blob) return null;
  const normalized = collaboratorEmail.trim().toLowerCase();
  const collaborators = Array.from(new Set([...(blob.collaborators || []), normalized]));
  const updated = { ...blob, collaborators };
  await redis.set(key, updated);
  await redis.sadd(engineerSharedWithKey(normalized), sharedWithEntry(ownerEmail, projectId));
  return updated;
}

export async function removeEngineerCollaborator(ownerEmail, projectId, collaboratorEmail) {
  const key = engineerProjectKey(ownerEmail, projectId);
  const blob = await redis.get(key);
  if (!blob) return null;
  const normalized = collaboratorEmail.trim().toLowerCase();
  const collaborators = (blob.collaborators || []).filter((e) => e !== normalized);
  const updated = { ...blob, collaborators };
  await redis.set(key, updated);
  await redis.srem(engineerSharedWithKey(normalized), sharedWithEntry(ownerEmail, projectId));
  return updated;
}

// Projects shared WITH this email (as a collaborator, never as owner) —
// resolved to the same {id, name, updatedAt, thumbnail} shape
// listEngineerProjects returns for owned projects, plus ownerEmail (every
// later load/save/leave call for a shared project needs it, since the
// project is addressed by its owner's email, not the collaborator's).
export async function listSharedEngineerProjects(collaboratorEmail) {
  const entries = await redis.smembers(engineerSharedWithKey(collaboratorEmail));
  if (!entries.length) return [];
  const parsed = entries.map((e) => {
    const sep = e.indexOf('|');
    return { ownerEmail: e.slice(0, sep), projectId: e.slice(sep + 1) };
  });
  const blobs = await Promise.all(parsed.map(({ ownerEmail, projectId }) => redis.get(engineerProjectKey(ownerEmail, projectId))));
  return parsed
    .map(({ ownerEmail, projectId }, i) => {
      const p = blobs[i];
      if (!p) return null; // stale reverse-index entry (project since deleted) — drop it
      return {
        id: projectId,
        ownerEmail,
        name: (p.project && p.project.project && p.project.project.name) || 'Untitled',
        updatedAt: p.updatedAt || null,
        thumbnail: (p.project && p.project.project && p.project.project.thumbnail) || null,
      };
    })
    .filter(Boolean);
}

export async function listEngineerProjects(email) {
  const ids = await redis.smembers(engineerProjectIndexKey(email));
  if (!ids.length) return [];
  const projects = await Promise.all(ids.map((id) => redis.get(engineerProjectKey(email, id))));
  return ids
    .map((id, i) => {
      const p = projects[i];
      if (!p) return null;
      // p.project is the blob the client saves — itself shaped
      // { project: {id, name, thumbnail, ...}, rooms, stairs, columns, walls }
      // (see engineers-app's useProjectStore/createEmptyProject) — so the
      // actual name/thumbnail are one level deeper, at p.project.project.*.
      // thumbnail is already a small (~tens of KB) JPEG data URL the
      // client itself downsized before saving (lib/thumbnail.js), so
      // including it here is cheap — this whole blob was already fetched
      // from Redis above just to pull out the name.
      return {
        id,
        name: (p.project && p.project.project && p.project.project.name) || 'Untitled',
        updatedAt: p.updatedAt || null,
        thumbnail: (p.project && p.project.project && p.project.project.thumbnail) || null,
      };
    })
    .filter(Boolean);
}

function referralCodeKey(code) {
  return 'lamsa:refcode:' + code;
}

function referralOwnerKey(email) {
  return 'lamsa:refcode_owner:' + email.trim().toLowerCase();
}

function referralCountKey(email) {
  return 'lamsa:referrals:' + email.trim().toLowerCase();
}

function referralIpKey(referrerEmail, ip) {
  return 'lamsa:referral-ip:' + referrerEmail.trim().toLowerCase() + ':' + ip;
}

// Every user gets one stable short code the first time it's asked for
// (shown on their own invite link), generated lazily rather than at
// account creation so it also backfills accounts created before this
// existed. NX on the code->owner mapping guards the astronomically
// unlikely random collision by just retrying with a fresh code.
export async function getOrCreateReferralCode(email) {
  const ownerKey = referralOwnerKey(email);
  const existing = await redis.get(ownerKey);
  if (existing) return existing;

  const code = crypto.randomBytes(4).toString('hex');
  const stored = await redis.set(referralCodeKey(code), email.trim().toLowerCase(), { nx: true });
  if (stored !== 'OK' && stored !== true) return getOrCreateReferralCode(email);

  await redis.set(ownerKey, code);
  return code;
}

export async function resolveReferralCode(code) {
  if (!code || typeof code !== 'string') return null;
  return redis.get(referralCodeKey(code.trim()));
}

export async function getReferralCount(email) {
  const val = await redis.get(referralCountKey(email));
  return typeof val === 'number' ? val : parseInt(val, 10) || 0;
}

// Grants the invite bonus (1 credit to each side) the first time a given
// new-user email is recorded as referred — the NX guard makes this safe to
// call from a retried request (Telegram login re-runs on every open) without
// paying out more than once for the same signup.
//
// `ip` (optional — callers that can't determine one pass undefined, and
// fail open) adds a second gate: a given referrer only ever gets credited
// once per IP. Without it, a referrer signing up unlimited disposable
// emails from their own device and referring each one to themselves was a
// trivial way to mint unlimited credit — for both halves of the bonus,
// since they also control the "new" account collecting its own +1.
// Scoped to (referrer, ip) rather than IP alone, so two different real
// people sharing one network can still each refer their own friends —
// only the same referrer repeatedly cashing in from the same IP is
// blocked, and the whole payout (both credits, the referral count) is
// withheld rather than just the referrer's half, since a blocked referral
// here is presumed to not be a genuine new signup either. Not a perfect
// fingerprint (a determined abuser can still cycle IPs) — it raises the
// cost of this without claiming to eliminate it.
export async function recordReferral(referrerEmail, newUserEmail, ip) {
  const guardKey = 'lamsa:referred_recorded:' + newUserEmail.trim().toLowerCase();
  const first = await redis.set(guardKey, referrerEmail.trim().toLowerCase(), { nx: true });
  if (first !== 'OK' && first !== true) return false;

  if (ip) {
    const claimed = await redis.set(referralIpKey(referrerEmail, ip), newUserEmail, { nx: true });
    if (claimed !== 'OK' && claimed !== true) return false;
  }

  await redis.incr(referralCountKey(referrerEmail));
  await addCredits(referrerEmail, 1);
  await addCredits(newUserEmail, 1);
  return true;
}

// === Shopping: product catalog ===
// A real catalog of furniture products with real store links, matched
// against vision-detected furniture attributes (see api/generate.js's
// shop_suggestions action) — never generated by an LLM. Follows the same
// JSON-blob-per-record + Set-index pattern as saveEngineerProject/
// listEngineerProjects above: one record per product, plus Sets for
// cheap filtering by category and by country without SCAN.
const PRODUCTS_ALL_KEY = 'lamsa:products:all';

function productKey(id) {
  return 'lamsa:product:' + id;
}
function productsByCategoryKey(category) {
  return 'lamsa:products:by-category:' + category;
}
function productsByCountryKey(country) {
  return 'lamsa:products:by-country:' + country;
}

// Upserts a product (generates an id if the caller didn't supply one) and
// (re)indexes it by category/country. Call again with the same id to update
// an existing record — e.g. from the link-checker marking it inactive, or
// from the admin page editing a product's details. category/country are
// normalized here so matching is never broken by inconsistent casing
// between how a product was entered and how a detected item is queried.
export async function saveProduct(product) {
  const id = product.id || crypto.randomUUID();
  const record = { ...product, id };
  if (record.category) record.category = String(record.category).trim().toLowerCase();
  if (record.country) record.country = String(record.country).trim().toUpperCase();
  await redis.set(productKey(id), record);
  await redis.sadd(PRODUCTS_ALL_KEY, id);
  if (record.category) await redis.sadd(productsByCategoryKey(record.category), id);
  if (record.country) await redis.sadd(productsByCountryKey(record.country), id);
  return record;
}

export async function getProduct(id) {
  return redis.get(productKey(id));
}

export async function listAllProductIds() {
  return redis.smembers(PRODUCTS_ALL_KEY);
}

// Removes a product entirely — from its own record and every index Set it
// could be listed under. Used by the admin page to retire a bad/discontinued
// entry (as opposed to updateProductLinkStatus, which just flips `active`).
export async function deleteProduct(id) {
  const existing = await getProduct(id);
  if (!existing) return false;
  await redis.srem(PRODUCTS_ALL_KEY, id);
  if (existing.category) await redis.srem(productsByCategoryKey(existing.category), id);
  if (existing.country) await redis.srem(productsByCountryKey(existing.country), id);
  await redis.del(productKey(id));
  return true;
}

// The actual matching step behind shop_suggestions: products that are both
// the right kind of furniture AND sold in the shopper's country — color/style
// scoring on top of this is done in-memory by the caller, not here. The
// extra field check guards against a stale index entry (e.g. a product
// whose category was edited without this function also cleaning up its old
// index Set membership) silently resurfacing under a category/country it no
// longer actually belongs to.
export async function getProductsByCategoryAndCountry(category, country) {
  const ids = await redis.sinter(productsByCategoryKey(category), productsByCountryKey(country));
  if (!ids.length) return [];
  const products = await Promise.all(ids.map((id) => getProduct(id)));
  return products.filter((p) => p && p.active !== false && p.category === category && p.country === country);
}

// Called by the daily link-checker cron (api/status.js) — merges rather than
// overwrites so it can't clobber fields it doesn't know about.
export async function updateProductLinkStatus(id, active) {
  const existing = await getProduct(id);
  if (!existing) return null;
  const updated = { ...existing, active, last_checked: new Date().toISOString() };
  await redis.set(productKey(id), updated);
  return updated;
}

// === Shopping: per-image suggestion cache ===
// Keyed by a hash of the final generated image's URL (stable and derivable
// by both the client and the server without threading an extra id through
// the generation pipeline) so re-opening the same result never re-runs the
// vision call. 60 days comfortably outlives how long a user keeps coming
// back to one generated design, without growing the keyspace forever.
const SHOP_SUGGESTIONS_TTL = 60 * 60 * 24 * 60;

function shopSuggestionsKey(imageUrl, country) {
  const hash = crypto.createHash('sha1').update(imageUrl + '|' + country).digest('hex');
  return 'lamsa:shop-suggestions:' + hash;
}

export async function getShopSuggestionsCache(imageUrl, country) {
  return redis.get(shopSuggestionsKey(imageUrl, country));
}

export async function setShopSuggestionsCache(imageUrl, country, data) {
  await redis.set(shopSuggestionsKey(imageUrl, country), data, { ex: SHOP_SUGGESTIONS_TTL });
}

// === Shopping: click tracking ===
// A running per-product counter (for simple popularity ranking later) plus a
// capped recent-activity log — same capped-list shape as saveDesignToHistory
// above, so the admin page can show "what's being clicked" without a new
// storage pattern.
const PRODUCT_CLICKS_LOG_KEY = 'lamsa:product_clicks_log';
const MAX_PRODUCT_CLICKS_LOG = 500;

function productClickCountKey(productId) {
  return 'lamsa:product_clicks:' + productId;
}

export async function trackProductClick(productId, meta = {}) {
  await redis.incr(productClickCountKey(productId));
  const entry = JSON.stringify({ productId, ...meta, at: new Date().toISOString() });
  await redis.lpush(PRODUCT_CLICKS_LOG_KEY, entry);
  await redis.ltrim(PRODUCT_CLICKS_LOG_KEY, 0, MAX_PRODUCT_CLICKS_LOG - 1);
}

export async function getProductClickCount(productId) {
  const val = await redis.get(productClickCountKey(productId));
  return typeof val === 'number' ? val : parseInt(val, 10) || 0;
}
