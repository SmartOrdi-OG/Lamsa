import {
  redis, deductCredit, addCredits, ensureWelcomeCredit, getClientIp, incrementGenerationCount, logError,
  getShopSuggestionsCache, setShopSuggestionsCache, getProductsByCategoryAndCountry, trackProductClick,
  markChargedRequest
} from './_db.js';
import { requireSessionEmail } from './_auth.js';
import { randomUUID } from 'crypto';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

// Two-stage pipeline instead of two independent models racing on the same
// source photo: Flux Kontext Pro (fast, cheap, consistent) does the first
// full redesign pass, then Nano Banana Pro (Gemini 3 Pro Image; better at
// reasoning about lighting/object relationships) polishes THAT result
// instead of starting over from the original photo. One coherent final
// image instead of two independent, sometimes unrelated, opinions.
const FLUX_SUBMIT_URL = 'https://queue.fal.run/fal-ai/flux-pro/kontext';
const NANO_SUBMIT_URL = 'https://queue.fal.run/fal-ai/nano-banana-pro/edit';
// Depth-conditioned generation for the 3D Designer's "AI Photoreal Render"
// only (design3d's depth_mode flag below) — unlike Kontext's img2img, which
// edits the source pixels directly (so a low `strength` is the only thing
// stopping it from redrawing the actual flat-shaded 3D screenshot into the
// final look, capping how photoreal it can get), this locks geometry/layout/
// furniture placement to a depth map instead of pixel similarity, so the
// prompt is free to ask for fully reimagined materials/lighting without any
// drift risk to the room layout itself.
//
// This used to go through fal-ai/flux-pro/v1/depth, which ran its own depth
// estimation on the source photo. That endpoint is now deprecated by fal.ai
// itself (confirmed on its own docs page: "This model is no longer
// supported") — a very plausible explanation, on top of whatever else, for
// why real generations kept coming back missing furniture/windows/doors that
// the sent frame and prompt both clearly had. Switched to speridlabs/iris-z,
// a currently-supported depth-to-image model, and — rather than handing it a
// color photo to estimate depth from, same as before — design3d now renders
// a REAL depth map directly from the Three.js scene itself (see
// d3dCaptureFrontalFrame's depth pass in design-3d.html), which is far more
// reliable than any photo-based estimator for a flat-shaded CG screenshot.
// Its status/result polling uses the same bare-app-base convention as
// flux-pro/nano-banana-pro below (not the sub-route-keeping path its own
// OpenAPI spec describes, which 405'd in production) — see the `iris` entry
// in api/status.js's APP_BASES.
const IRIS_DEPTH_SUBMIT_URL = 'https://queue.fal.run/speridlabs/iris-z/depth-to-image';

function refineTokenKey(token) {
  return 'lamsa:refine:' + token;
}

function buildFluxBody({ prompt, image_url, count, guidance_scale, aspect_ratio, strength }) {
  const body = {
    prompt,
    image_url: image_url || undefined,
    num_images: count,
    guidance_scale,
    aspect_ratio,
    output_format: 'jpeg',
    safety_tolerance: '2'
  };
  // strength (0-1) caps how much the output is allowed to differ from
  // image_url, independent of guidance_scale (which only controls how
  // closely the model follows the prompt). fal.ai defaults this to 0.1 when
  // omitted — far too conservative for a full room redesign — so only the
  // caller's explicit choice is forwarded, and only when there's a source
  // image to edit.
  if (image_url && typeof strength === 'number') {
    body.strength = strength;
  }
  return body;
}

// depth_format: 'disparity' (fal.ai: "bright = near") matches exactly how
// design3d's depth pass encodes its render — confirmed with an isolated
// Three.js test (two planes at known distances, read back with
// gl.readPixels) before wiring this up, specifically because the opposite
// convention ('depth': "bright = far") was the first, wrong guess.
// iris-z's own input schema (confirmed directly against its API docs, not
// assumed from flux's shape) has no num_images/num_outputs/batch_size field
// at all -- it always returns exactly one image per request. Sending an
// extra, unrecognized num_images field here is exactly the kind of thing
// that gets rejected by a strict (pydantic-style) schema -- and matches a
// real production failure: the status/result poll for a submitted request
// came back 422 (Unprocessable Entity), which only a worker-side validation
// error on the submitted body would explain, since the submission's own
// HTTP response had already accepted it and returned a request_id.
function buildIrisBody({ prompt, depth_image_url, guidance_scale }) {
  return {
    // iris-z's own schema hard-caps this at 4096 chars (confirmed by the
    // exact 422 this caused in production: {"type":"string_too_long",
    // "loc":["body","prompt"],"msg":"String should have at most 4096
    // characters"}) -- design3d's own prompt already runs long before even
    // adding the per-generation geometryLockNote on top of it (see caller),
    // so this can genuinely overflow. Truncating only affects the tail of
    // the extra geometry/color notes, never the core instruction at the
    // front of D3D_PHOTOREAL_PROMPT.
    prompt: (prompt || '').slice(0, 4096),
    depth_image_url,
    depth_format: 'disparity',
    resolution: '1024',
    guidance_scale,
    output_format: 'jpeg'
  };
}

function buildNanoBody({ prompt, image_url, count }) {
  const body = {
    prompt,
    num_images: count,
    output_format: 'jpeg'
  };
  if (image_url) body.image_urls = [image_url];
  return body;
}

async function submitToFal(FAL_API_KEY, url, body) {
  const falRes = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Key ${FAL_API_KEY}`
    },
    body: JSON.stringify(body)
  });

  const rawText = await falRes.text();
  let data;
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch (parseErr) {
    throw new Error('Non-JSON response from fal.ai (' + falRes.status + '): ' + rawText.slice(0, 300));
  }

  if (!falRes.ok) {
    throw new Error('fal.ai submit failed (' + falRes.status + '): ' + rawText.slice(0, 300));
  }
  if (!data.request_id) {
    throw new Error('fal.ai submit response missing request_id: ' + rawText.slice(0, 300));
  }
  return data.request_id;
}

// === SHOPPING: furniture detection + catalog matching ===
// Hard rule: the model only ever returns attributes (category/color/style),
// never a URL or store name — those come exclusively from the real catalog
// in Redis (see _db.js). An item with no catalog match is dropped from the
// response rather than shown with a fake/placeholder link.
const FurnitureItem = z.object({
  category: z.string().describe('one general lowercase word, e.g. sofa, armchair, coffee_table, dining_table, bed, wardrobe, desk, bookshelf, lamp, rug, mirror, cabinet'),
  color: z.string().describe('the dominant color, one or two words'),
  style: z.string().describe('one general style word, e.g. modern, classic, scandinavian, industrial, minimalist')
});
const FurnitureDetection = z.object({ items: z.array(FurnitureItem).max(8) });

const anthropic = process.env.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }) : null;

// Every image_url this feature ever receives is a just-generated design,
// hosted on fal.ai's own CDN (see d3dPollForResult/d3dRefineWithNano etc. in
// each caller page) — same host allowlist as api/download-image.js.
const SHOP_SUGGEST_IMAGE_HOST_SUFFIXES = ['.fal.media', '.fal.run', 'fal.media', 'fal.run'];

// Downloads the image ourselves and hands Claude the bytes directly
// (source: 'base64') instead of a source: 'url' for Claude's own servers to
// fetch. Handing Claude a raw fal.ai URL intermittently failed in production
// with "400 Unable to download the file" (confirmed via the admin error
// log) — fal.ai's CDN is reachable fine server-to-server (api/download-image.js
// already proves this), so the likely cause is fal.ai treating Anthropic's
// fetcher differently (rate limits, bot/CORS-style filtering) than our own
// server. Downloading here removes that whole dependency.
async function fetchImageAsBase64(imageUrl) {
  const parsed = new URL(imageUrl);
  const hostOk = SHOP_SUGGEST_IMAGE_HOST_SUFFIXES.some((suffix) =>
    parsed.hostname === suffix.replace(/^\./, '') || parsed.hostname.endsWith(suffix)
  );
  if (!hostOk) throw new Error('Image host not allowed');

  const resp = await fetch(parsed.toString());
  if (!resp.ok) throw new Error(`Failed to download image (${resp.status})`);
  const mediaType = resp.headers.get('content-type') || 'image/jpeg';
  const data = Buffer.from(await resp.arrayBuffer()).toString('base64');
  return { mediaType, data };
}

// === INSPIRATIONS STYLE-TRANSFER: room-geometry lock ===
// Nano Banana Pro's style-reference edit (two input images: the user's own
// room + a style photo) has no numeric "stick to the source pixels" knob
// the way Flux Kontext's img2img `strength` does -- the prompt's plain-
// English "keep the FIRST image's room exactly as it is" instruction is the
// only lever, and in practice the model sometimes still drifts toward
// reproducing the STYLE image's own room instead (confirmed by a real user
// report + the two earlier prompt-wording attempts documented above this
// function, neither of which fully closed the gap). Rather than rephrase
// the same instruction a third time, have Claude actually look at the
// user's room first and describe its fixed geometry in concrete, checkable
// terms -- window/door count and position, room shape, any built-in
// features -- then fold that description into the prompt as an explicit
// checklist instead of leaving the model to infer "keep this the same" from
// the photo alone.
const RoomGeometryDescription = z.object({
  windows: z.string().describe('how many windows are visible and roughly where each one is (which wall, how high, how wide) -- "none visible" if there are none'),
  doors: z.string().describe('how many doors/doorways are visible and roughly where each one is -- "none visible" if there are none'),
  room_shape: z.string().describe('the room\'s approximate shape and proportions, e.g. "narrow rectangular room, roughly twice as long as it is wide"'),
  room_scale: z.string().describe('the room\'s real apparent SIZE, estimated from the furniture/objects already in it as a size reference -- e.g. "small bedroom, roughly 3x4 meters, barely fits a double bed and a nightstand with little walking space" or "spacious living room, several meters of open floor around the furniture". Be concrete and comparative (small/cramped vs. spacious/roomy), not just a shape description.'),
  fixed_features: z.string().describe('any built-in or immovable features visible (radiators, built-in closets/alcoves, sloped ceiling, exposed beams, etc) -- empty string if none stand out')
});

async function describeRoomGeometry(imageUrl) {
  const { mediaType, data } = await fetchImageAsBase64(imageUrl);
  const response = await anthropic.messages.parse({
    model: 'claude-opus-5-5',
    max_tokens: 1024,
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: mediaType, data } },
        {
          type: 'text',
          text: 'Describe only this room\'s fixed physical geometry -- not its furniture, decor, or style. Be precise about window and door count/position, the room\'s overall shape and proportions, its real apparent size (small/cramped vs. spacious), and any immovable built-in features. This description will be used to make sure an AI-generated redesign of this exact room keeps its real structure, scale, and sense of space unchanged -- virtual staging must never make a small room look bigger or more spacious than it really is.'
        }
      ]
    }],
    output_config: { format: zodOutputFormat(RoomGeometryDescription) }
  });
  return response.parsed_output || null;
}

// againstStyleReference: true for the style-transfer caller below, which
// hands the model a SECOND (style reference) image it must not let leak
// into the output room's geometry; the depth_mode caller has no second
// image, so it leaves this off.
function geometryLockNote(geo, { againstStyleReference = false } = {}) {
  if (!geo) return '';
  return `\n\nThe${againstStyleReference ? ' FIRST image\'s' : ''} actual fixed geometry, confirmed by careful inspection -- your output must match this exactly` +
    (againstStyleReference ? ', regardless of anything the SECOND (style reference) image shows' : '') + ': ' +
    `Windows: ${geo.windows}. Doors: ${geo.doors}. Room shape/proportions: ${geo.room_shape}. Room size: ${geo.room_scale}.` +
    (geo.fixed_features ? ` Fixed built-in features: ${geo.fixed_features}.` : '') +
    ' Any wall surface not specifically described above as a window or door opening must remain fully solid -- do not add any windows, doors, skylights, glass panels, or other openings anywhere else, even if something on that wall (a picture frame, a decorative panel, a piece of furniture) might look superficially window-like. If no windows are listed above, the finished image must contain zero windows; if exactly one door is listed, the finished image must contain that one door and no others.' +
    ' Do NOT make the room look larger, more spacious, taller, or roomier than this -- a small/cramped room must stay small and cramped in your output, just restyled. New furniture must be sized to still fit exactly as snugly (or as spaciously) as the original furniture did.';
}

// === INSPIRATIONS STYLE-TRANSFER: post-generation geometry check ===
// A second, independent safety net on top of geometryLockNote above: once a
// style-transfer result exists, ask Claude to compare it against the user's
// real room and judge ONLY whether the fixed geometry still matches
// (furniture/decor/color/material are explicitly out of scope -- those are
// supposed to change). A mismatch triggers exactly one free retry (no
// second credit charge -- the original generation already paid for this)
// with a stronger, failure-aware prompt; never more than one, so a
// genuinely stubborn case still resolves in bounded time instead of
// silently retrying forever.
const RedesignGeometryMatch = z.object({
  matches: z.boolean().describe('true if the second image keeps the first image\'s fixed room geometry -- same number/position of windows and doors, same overall room shape, and the SAME apparent size/scale (not enlarged, shrunk, or made to look more spacious/roomier). Ignore furniture, decor, wall color, and materials entirely -- those are supposed to change.'),
  reason: z.string().describe('one short sentence explaining the verdict')
});

async function verifyRedesignGeometry(originalUrl, resultUrl) {
  const [orig, result] = await Promise.all([fetchImageAsBase64(originalUrl), fetchImageAsBase64(resultUrl)]);
  const request = {
    model: 'claude-opus-5-5',
    // Was 512 -- the lowest cap in this file. The admin error log showed one
    // verdict cut off mid-JSON ("Unterminated string in JSON at position 74"),
    // i.e. the response hit the token cap before the structured output was
    // finished. max_tokens is only a ceiling (billing is per token actually
    // generated), so raising it costs nothing on normal, short verdicts.
    max_tokens: 2048,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'FIRST image -- the user\'s real room, unmodified:' },
        { type: 'image', source: { type: 'base64', media_type: orig.mediaType, data: orig.data } },
        { type: 'text', text: 'SECOND image -- an AI-generated restyling of that same room:' },
        { type: 'image', source: { type: 'base64', media_type: result.mediaType, data: result.data } },
        {
          type: 'text',
          text: 'Judge ONLY whether the second image keeps the first image\'s fixed room geometry -- same number and position of windows and doors, same overall room shape, and critically the SAME apparent size/scale (a small, cramped room must not come back looking larger, taller, or more spacious -- that is a common failure mode of this kind of AI redesign and should count as a mismatch even if the layout otherwise looks right). Completely ignore furniture, decor, wall color, and materials -- those are supposed to change.'
        }
      ]
    }],
    output_config: { format: zodOutputFormat(RedesignGeometryMatch) }
  };

  // A truncated response surfaces either as a parse error thrown by the SDK
  // or as stop_reason 'max_tokens' with no parsed_output. Retry exactly once
  // in either case -- any other error (network, auth, image download) is
  // rethrown immediately and handled by the caller's fail-open path.
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await anthropic.messages.parse(request);
      if (response.parsed_output) return response.parsed_output;
      if (response.stop_reason === 'max_tokens' && attempt === 1) {
        console.warn('[api/generate] verify_redesign hit max_tokens, retrying once');
        continue;
      }
      return null;
    } catch (err) {
      const truncated = /Failed to parse structured output/i.test(err && err.message || '');
      if (truncated && attempt === 1) {
        console.warn('[api/generate] verify_redesign returned unparseable output, retrying once:', err.message);
        continue;
      }
      throw err;
    }
  }
  return null;
}

async function handleVerifyRedesign(req, res) {
  if (!anthropic) return res.status(500).json({ error: 'ANTHROPIC_API_KEY not configured' });
  const normalizedEmail = await requireSessionEmail(req);
  if (!normalizedEmail) return res.status(401).json({ error: 'Please log in', code: 'not_logged_in' });

  const { original_image_url, result_image_url, prompt, reference_image_url } = req.body || {};
  if (!original_image_url || !result_image_url) {
    return res.status(400).json({ error: 'original_image_url and result_image_url are required' });
  }

  try {
    const verdict = await verifyRedesignGeometry(original_image_url, result_image_url);
    if (!verdict || verdict.matches) {
      return res.status(200).json({ matches: true });
    }

    // Needs a prompt to retry with either way. The style-reference flow also
    // needs its reference_image_url back (a second image the retry must keep
    // blending in) -- any other caller (e.g. design3d's photoreal render)
    // retries against just the one original image.
    const FAL_API_KEY = (process.env.FAL_API_KEY || '').trim().replace(/\s+/g, '');
    if (!prompt || !FAL_API_KEY) {
      return res.status(200).json({ matches: false, final: true, reason: verdict.reason });
    }

    const strongerPrompt = prompt +
      '\n\nIMPORTANT CORRECTION: a previous attempt at this exact task failed to preserve the FIRST image\'s real room geometry -- it drifted toward a different room (reason noted: "' + verdict.reason + '"). This time you MUST keep the FIRST image\'s exact window count/position, door position, and room shape/proportions unchanged. Re-examine the FIRST image carefully before generating.';

    const nanoBody = buildNanoBody({ prompt: strongerPrompt, image_url: original_image_url, count: 1 });
    if (reference_image_url) nanoBody.image_urls = [original_image_url, reference_image_url];

    const request_id = await submitToFal(FAL_API_KEY, NANO_SUBMIT_URL, nanoBody);
    await incrementGenerationCount();
    return res.status(200).json({ matches: false, retry: { model: 'nano', request_id } });
  } catch (err) {
    console.error('[api/generate] verify_redesign failed:', err.message);
    await logError('generate:verify_redesign', err.message, err.stack);
    // Fail open -- never block the user from seeing their (unverified)
    // result over a problem with the verification step itself.
    return res.status(200).json({ matches: true });
  }
}

async function detectFurnitureItems(imageUrl) {
  const { mediaType, data } = await fetchImageAsBase64(imageUrl);
  const response = await anthropic.messages.parse({
    model: 'claude-opus-5-5',
    max_tokens: 2048,
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: mediaType, data } },
        {
          type: 'text',
          text: 'Identify the distinct furniture and decor pieces visible in this room photo (sofas, chairs, tables, beds, storage, lighting, rugs, mirrors, etc). Do not include walls, floors, windows, doors, or anything you are not confident is actually visible. For each piece give only its category, dominant color, and style — nothing else.'
        }
      ]
    }],
    output_config: { format: zodOutputFormat(FurnitureDetection) }
  });
  return response.parsed_output ? response.parsed_output.items : [];
}

// Products are already filtered to (category, country) by the catalog query
// — this just ranks that set by how well color/style match the detected
// item, so a closer match surfaces first among several same-category
// products for the same country.
function rankProducts(item, products) {
  const wantColor = (item.color || '').toLowerCase();
  const wantStyle = (item.style || '').toLowerCase();
  return products
    .map((p) => {
      let score = 0;
      if ((p.color || '').toLowerCase() === wantColor) score += 2;
      if ((p.style || '').toLowerCase() === wantStyle) score += 1;
      return { product: p, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((entry) => entry.product);
}

// Public-safe product shape for the frontend — never leaks internal fields
// (active/last_checked bookkeeping) it has no use for.
function toPublicProduct(p) {
  return {
    id: p.id,
    name_ar: p.name_ar,
    name_en: p.name_en,
    price: p.price,
    currency: p.currency,
    store: p.store,
    image_url: p.image_url,
    product_url: p.product_url,
    affiliate_url: p.affiliate_url || null
  };
}

async function handleShopSuggestions(req, res) {
  if (!redis) return res.status(500).json({ error: 'Database not configured' });
  if (!anthropic) return res.status(500).json({ error: 'ANTHROPIC_API_KEY not configured' });

  const normalizedEmail = await requireSessionEmail(req);
  if (!normalizedEmail) return res.status(401).json({ error: 'Please log in', code: 'not_logged_in' });

  const { image_url, country } = req.body || {};
  if (!image_url) return res.status(400).json({ error: 'image_url is required' });
  const normalizedCountry = (country || 'EU').toUpperCase();

  try {
    const cached = await getShopSuggestionsCache(image_url, normalizedCountry);
    if (cached) return res.status(200).json(cached);

    const items = await detectFurnitureItems(image_url);

    const results = [];
    for (const item of items) {
      const candidates = await getProductsByCategoryAndCountry((item.category || '').toLowerCase(), normalizedCountry);
      if (!candidates.length) continue; // no catalog match — drop the item, never show a fake link
      const matched = rankProducts(item, candidates);
      if (!matched.length) continue;
      results.push({
        category: item.category,
        color: item.color,
        style: item.style,
        products: matched.map(toPublicProduct)
      });
    }

    const payload = { items: results };
    await setShopSuggestionsCache(image_url, normalizedCountry, payload);
    return res.status(200).json(payload);
  } catch (err) {
    console.error('[api/generate] shop_suggestions failed:', err.message);
    await logError('generate:shop_suggestions', err.message, err.stack);
    return res.status(502).json({ error: err.message });
  }
}

async function handleTrackClick(req, res) {
  if (!redis) return res.status(500).json({ error: 'Database not configured' });
  const normalizedEmail = await requireSessionEmail(req);
  const { productId } = req.body || {};
  if (!productId || typeof productId !== 'string') return res.status(400).json({ error: 'productId is required' });

  try {
    await trackProductClick(productId, { email: normalizedEmail || null });
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[api/generate] track_click failed:', err.message);
    await logError('generate:track_click', err.message, err.stack);
    return res.status(502).json({ error: err.message });
  }
}

export default async function handler(req, res) {
  console.log('[api/generate] handler invoked, method:', req.method);

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // Shopping actions are dispatched before the fal.ai/credit logic below —
  // they share this file only because of Vercel's 12-function cap (see
  // api/me.js for the same reasoning), not because they're part of the
  // image-generation pipeline itself.
  const { action } = req.body || {};
  if (action === 'shop_suggestions') return handleShopSuggestions(req, res);
  if (action === 'track_click') return handleTrackClick(req, res);
  if (action === 'verify_redesign') return handleVerifyRedesign(req, res);

  const FAL_API_KEY = (process.env.FAL_API_KEY || '').trim().replace(/\s+/g, '');
  if (!FAL_API_KEY) {
    console.error('[api/generate] FAL_API_KEY not configured');
    return res.status(500).json({ error: 'FAL_API_KEY not configured' });
  }

  const { prompt, image_url, depth_image_url, num_images = 1, guidance_scale = 3.5, aspect_ratio, strength, refine_token, reference_image_url, depth_mode } = req.body;
  // '16:9' only makes sense as a default for the photo-less (planner-only)
  // path — forcing it onto an actual image edit was making Flux Kontext Pro
  // reframe the source photo into a different aspect ratio than it was
  // shot in (e.g. a 4:3 upload coming back as 16:9), which requires it to
  // invent or trim content at the edges — a real cause of "the door moved"
  // / "the room shape changed" reports, separate from the structural-lock
  // prompt wording. With an image_url, leave it unset so fal.ai matches
  // the source image's own dimensions instead.
  const effectiveAspectRatio = aspect_ratio || (image_url ? undefined : '16:9');

  if (!prompt) return res.status(400).json({ error: 'prompt is required' });
  // image_url (the color frame) still feeds describeRoomGeometry/
  // verifyRedesignGeometry below; depth_image_url is the actual generation
  // control image.
  if (depth_mode && (!image_url || !depth_image_url)) {
    return res.status(400).json({ error: 'image_url and depth_image_url are required for depth_mode' });
  }

  if (!redis) {
    console.error('[api/generate] Upstash Redis not configured');
    return res.status(500).json({ error: 'Database not configured' });
  }

  // The email that gets billed/credited comes only from the verified
  // session cookie, never from the request body — a client-supplied email
  // can't be trusted to spend or refund someone else's credits.
  const normalizedEmail = await requireSessionEmail(req);
  if (!normalizedEmail) {
    return res.status(401).json({ error: 'Please log in', code: 'not_logged_in' });
  }

  // === STYLE-REFERENCE STAGE (Inspirations Gallery) ===
  // Applies a curated inspirations-gallery style photo to the user's own
  // room photo via Nano Banana Pro's multi-image input, skipping Flux
  // entirely — a single model call is enough since this isn't a full
  // from-scratch redesign, just a style transfer onto the user's existing
  // room. Costs the same 1 credit as a normal generation.
  if (reference_image_url) {
    if (!image_url) return res.status(400).json({ error: 'image_url is required' });

    await ensureWelcomeCredit(normalizedEmail, getClientIp(req));

    const newBalance = await deductCredit(normalizedEmail);
    if (newBalance === null) {
      console.log('[api/generate] blocked - no credits remaining for', normalizedEmail);
      return res.status(402).json({ error: 'No credits remaining', code: 'no_credits' });
    }
    console.log('[api/generate] deducted 1 credit from', normalizedEmail, '(style-reference) - remaining:', newBalance);

    // See geometryLockNote above -- best-effort only, a failure here just
    // means the prompt goes out without the extra checklist rather than
    // blocking a generation the user already paid for.
    let geometryNote = '';
    try {
      geometryNote = geometryLockNote(await describeRoomGeometry(image_url), { againstStyleReference: true });
    } catch (err) {
      console.error('[api/generate] room geometry description failed (continuing without it):', err.message);
    }

    const nanoBody = buildNanoBody({ prompt: prompt + geometryNote, image_url, count: 1 });
    nanoBody.image_urls = [image_url, reference_image_url];
    console.log('[api/generate] style-reference stage — submitting to nano-banana-pro:', JSON.stringify(nanoBody));

    try {
      const request_id = await submitToFal(FAL_API_KEY, NANO_SUBMIT_URL, nanoBody);
      await incrementGenerationCount();
      await markChargedRequest(request_id, normalizedEmail);
      return res.status(200).json({ requests: [{ model: 'nano', request_id }] });
    } catch (err) {
      console.error('[api/generate] style-reference submit failed:', err.message);
      await logError('generate:style-reference', err.message, err.stack);
      try {
        await addCredits(normalizedEmail, 1);
      } catch (refundErr) {
        console.error('[api/generate] refund failed for', normalizedEmail, '-', refundErr.message);
      }
      return res.status(502).json({ error: err.message });
    }
  }

  // === REFINE STAGE ===
  // The frontend calls back in here with a token minted by the initial
  // stage below, once Flux's own result is ready, asking Nano Banana Pro to
  // polish it. No credit is deducted here — the whole two-stage pipeline
  // costs 1 credit total, charged up front in the initial stage. The token
  // is tied to the session that paid for it and only good for as many
  // calls as images Flux actually produced (up to 3, when the user asked
  // for multiple design variations), so this branch can't be called on its
  // own as a free generation.
  if (refine_token) {
    if (!image_url) return res.status(400).json({ error: 'image_url is required for the refine stage' });

    const tokenKey = refineTokenKey(refine_token);
    const tokenData = await redis.get(tokenKey);
    if (!tokenData || tokenData.email !== normalizedEmail || tokenData.remaining <= 0) {
      return res.status(403).json({ error: 'Invalid or expired refine token' });
    }

    const remaining = tokenData.remaining - 1;
    if (remaining <= 0) {
      await redis.del(tokenKey);
    } else {
      await redis.set(tokenKey, { email: normalizedEmail, remaining }, { ex: 600 });
    }

    const nanoBody = buildNanoBody({ prompt, image_url, count: 1 });
    console.log('[api/generate] refine stage — submitting to nano-banana-pro:', JSON.stringify(nanoBody));

    try {
      const request_id = await submitToFal(FAL_API_KEY, NANO_SUBMIT_URL, nanoBody);
      await incrementGenerationCount();
      return res.status(200).json({ requests: [{ model: 'nano', request_id }] });
    } catch (err) {
      console.error('[api/generate] refine submit failed:', err.message);
      await logError('generate:refine', err.message, err.stack);
      return res.status(502).json({ error: err.message });
    }
  }

  // === INITIAL STAGE ===
  // Defensive fallback — the welcome credit is normally granted right at
  // registration, but this covers any account that predates that or was
  // created some other way. A no-op if the balance already exists.
  await ensureWelcomeCredit(normalizedEmail, getClientIp(req));

  const newBalance = await deductCredit(normalizedEmail);
  if (newBalance === null) {
    console.log('[api/generate] blocked - no credits remaining for', normalizedEmail);
    return res.status(402).json({ error: 'No credits remaining', code: 'no_credits' });
  }
  console.log('[api/generate] deducted 1 credit from', normalizedEmail, '- remaining:', newBalance);

  // Submit to the fal.ai QUEUE instead of the synchronous endpoint. These
  // generations regularly take 15-30s+, which exceeds Vercel's serverless
  // function timeout on the sync endpoint (the function gets killed
  // mid-request and the frontend is left spinning forever). The queue
  // endpoint returns a request_id immediately; the frontend polls
  // /api/status for completion, then calls back in here with a
  // refine_token once Flux's result is ready.
  const count = Math.max(1, Number(num_images) || 1);
  // depth_mode (design3d's AI Photoreal Render only — see IRIS_DEPTH_SUBMIT_URL
  // above) swaps the submit target/body shape; every other tool's call keeps
  // going through Kontext exactly as before.
  const submitUrl = depth_mode ? IRIS_DEPTH_SUBMIT_URL : FLUX_SUBMIT_URL;

  // Even with a real depth map (not an estimated one) rendered straight from
  // the 3D scene, a window/door's glass or opening can still sit essentially
  // flush with the wall plane around it in this app's models — no strong
  // depth discontinuity for the model to pick up on its own — so it can
  // still come back with windows/doors dropped and new furniture invented in
  // their place (confirmed by a real user report, against the old estimated-
  // depth model; this residual gap is about the 3D models' own geometry, not
  // which depth-conditioned model is used, so the same fix still applies).
  // Have Claude describe the screenshot's actual window/door count and
  // position in words, and fold that into the prompt as an explicit
  // checklist the depth map can't provide on its own.
  let effectivePrompt = prompt;
  if (depth_mode) {
    try {
      effectivePrompt = prompt + geometryLockNote(await describeRoomGeometry(image_url));
    } catch (err) {
      console.error('[api/generate] room geometry description failed for depth_mode (continuing without it):', err.message);
    }
  }

  const fluxBody = depth_mode
    ? buildIrisBody({ prompt: effectivePrompt, depth_image_url, guidance_scale })
    : buildFluxBody({ prompt, image_url, count, guidance_scale, aspect_ratio: effectiveAspectRatio, strength });
  console.log('[api/generate] submitting to', depth_mode ? 'iris-depth' : 'flux', ':', JSON.stringify(fluxBody));

  let request_id;
  try {
    request_id = await submitToFal(FAL_API_KEY, submitUrl, fluxBody);
    await incrementGenerationCount(count);
    await markChargedRequest(request_id, normalizedEmail);
  } catch (err) {
    console.error('[api/generate] flux submit failed:', err.message);
    await logError('generate:flux', err.message, err.stack);
    try {
      await addCredits(normalizedEmail, 1);
    } catch (refundErr) {
      console.error('[api/generate] refund failed for', normalizedEmail, '-', refundErr.message);
    }
    return res.status(502).json({ error: err.message });
  }

  const refineToken = randomUUID();
  // 10 minutes comfortably covers the ~2.5 minute max poll window for
  // Flux's own result plus normal user latency before the frontend calls
  // back in for the refine stage. `remaining` allows one refine call per
  // image Flux actually produces (the frontend requested `count`, but a
  // partial fal.ai response could return fewer).
  await redis.set(refineTokenKey(refineToken), { email: normalizedEmail, remaining: count }, { ex: 600 });

  return res.status(200).json({ requests: [{ model: depth_mode ? 'iris' : 'flux', request_id }], refineToken });
}
