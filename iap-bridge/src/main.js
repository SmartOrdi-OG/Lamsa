// Bundled into js/capacitor-iap-bridge.js and loaded via a plain <script>
// tag by pages that can trigger a purchase. Outside the Capacitor iOS app
// (regular website, Android) every exported function is a harmless no-op —
// window.isCapacitorApp (js/platform.js) is only true inside that app shell,
// and purchase()/restorePurchases() both short-circuit on it before ever
// touching the native plugin bridge.
import { Purchases } from '@revenuecat/purchases-capacitor';
import { InAppReview } from '@capacitor-community/in-app-review';
import { AppleSignIn, SignInScope } from '@capawesome/capacitor-apple-sign-in';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { GoogleSignIn, ErrorCode as GoogleErrorCode } from '@capawesome/capacitor-google-sign-in';
import { Capacitor, registerPlugin } from '@capacitor/core';

// lamsa-media-plugin (../../lamsa-media-plugin) has no JS of its own to
// import — it's a native-only local Capacitor plugin (see its own
// package.json for why: the only published option for "save a video to
// the Photos library", @capacitor-community/media, ships a podspec only
// and silently fails to link under this project's SPM-only iOS build).
// registerPlugin() here is what actually binds this JS-side handle to
// that native class, by its jsName ('LamsaMedia').
const LamsaMediaPlugin = registerPlugin('LamsaMedia');

let configuredForEmail = null;
let configuring = null;

// Called once per page load, right after the page already knows the
// logged-in user's email (e.g. from its own /api/me check) — ties
// RevenueCat's customer record directly to the same email Stripe
// subscriptions are already keyed by, so api/me.js's sync_apple_entitlement
// action can look either up the same way. Safe to call redundantly (e.g.
// from a page that also calls it explicitly) — configuredForEmail guards
// against re-configuring for the same user.
async function init(email, apiKey) {
  if (!window.isCapacitorApp || !email || !apiKey) return;
  if (configuredForEmail === email) return;
  await Purchases.configure({ apiKey, appUserID: email });
  configuredForEmail = email;
}

// Lazily configures RevenueCat from the session's own /api/me + config
// endpoints, so pages don't each need to wire up their own init() call —
// purchase()/restorePurchases() below just call this first. Concurrent
// calls share one in-flight request rather than configuring twice.
async function ensureConfigured() {
  if (configuredForEmail) return true;
  if (configuring) return configuring;

  configuring = (async () => {
    try {
      const [meRes, cfgRes] = await Promise.all([
        fetch('/api/me', { credentials: 'include' }),
        fetch('/api/me?view=config')
      ]);
      if (!meRes.ok) return false;
      const me = await meRes.json();
      const cfg = await cfgRes.json();
      if (!me.email || !cfg.revenueCatPublicSdkKey) return false;
      await init(me.email, cfg.revenueCatPublicSdkKey);
      return !!configuredForEmail;
    } catch (e) {
      return false;
    } finally {
      configuring = null;
    }
  })();
  return configuring;
}

async function syncWithBackend() {
  const res = await fetch('/api/me', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'sync_apple_entitlement' })
  });
  let data = null;
  try { data = await res.json(); } catch (e) { /* no body */ }
  if (!res.ok) return { ok: false, error: (data && data.error) || 'Could not confirm the purchase — please try again' };
  return { ok: true, entitlement: data && data.entitlement };
}

// productId is one of APPLE_IAP_PLANS' keys in api/_stripe.js (e.g.
// "com.lamsaai.app.engineers.annual") — the caller already knows which
// plan it wants, so this skips RevenueCat's Offerings/Packages abstraction
// (one less thing to configure in the RevenueCat dashboard) and buys the
// StoreKit product directly.
async function purchase(productId) {
  if (!window.isCapacitorApp) return { ok: false, error: 'Not available outside the iOS app' };
  if (!(await ensureConfigured())) return { ok: false, error: 'Please sign in and try again' };
  try {
    const { products } = await Purchases.getProducts({ productIdentifiers: [productId] });
    if (!products || !products.length) return { ok: false, error: 'This plan is not available for purchase right now' };
    await Purchases.purchaseStoreProduct({ product: products[0] });
    return await syncWithBackend();
  } catch (err) {
    if (err && err.userCancelled) return { ok: false, cancelled: true };
    return { ok: false, error: (err && err.message) || 'Purchase failed' };
  }
}

// Required by App Store guideline 3.1.2 for any subscription — surfaced as
// a "Restore Purchases" action wherever the purchase button lives.
async function restorePurchases() {
  if (!window.isCapacitorApp) return { ok: false, error: 'Not available outside the iOS app' };
  if (!(await ensureConfigured())) return { ok: false, error: 'Please sign in and try again' };
  try {
    await Purchases.restorePurchases();
    return await syncWithBackend();
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Restore failed' };
  }
}

// Wraps StoreKit's native "ask to rate" sheet (SKStoreReviewController).
// Apple — not us — decides whether it actually shows (max 3 times per
// device per 365 days, among other heuristics), so this is safe to call
// after any good moment (e.g. a successful design generation) without
// tracking our own frequency cap. Silently does nothing outside the
// Capacitor iOS app, and swallows any native-side error since a missed
// review prompt should never surface as a user-visible failure.
async function requestReview() {
  if (!window.isCapacitorApp) return;
  try {
    await InAppReview.requestReview();
  } catch (err) {
    /* no-op — never let this block the caller's own success flow */
  }
}

// On iOS this plugin uses the native AuthenticationServices framework
// directly — no initialize()/clientId call needed (that's only required on
// Android/Web, which this app shell never runs on). email/givenName/
// familyName only come back on the user's very first sign-in with this app;
// on every later sign-in Apple returns them as null, so the server-side
// user record created on that first call is what later logins rely on —
// same constraint the web AppleID.auth.signIn() flow already has.
async function appleSignIn() {
  if (!window.isCapacitorApp) return { ok: false, error: 'Not available outside the iOS app' };
  try {
    const result = await AppleSignIn.signIn({ scopes: [SignInScope.Email, SignInScope.FullName] });
    if (!result || !result.idToken) return { ok: false, error: 'Apple sign-in failed — please try again' };
    const fullName = [result.givenName, result.familyName].filter(Boolean).join(' ') || null;
    return { ok: true, idToken: result.idToken, fullName };
  } catch (err) {
    if (err && err.code === 'SIGN_IN_CANCELED') return { ok: false, cancelled: true };
    return { ok: false, error: (err && err.message) || 'Apple sign-in failed' };
  }
}

// Google's own web SDK refuses to run inside this app's WKWebView, so the
// login page uses the native GoogleSignIn SDK here instead. Only app builds
// that include the plugin (and a GIDClientID in Info.plist) can use it —
// isAvailable() lets the page keep the Google button hidden on older
// builds instead of showing one that can't work. clientId is the WEB
// client ID (GOOGLE_CLIENT_ID, from /api/me?view=config): the native SDK
// passes it as serverClientID, so the ID token it returns is issued for
// that same audience the backend already verifies.
let googleInitializedFor = null;

function googleIsAvailable() {
  return !!window.isCapacitorApp && Capacitor.isPluginAvailable('GoogleSignIn');
}

async function googleSignIn(clientId) {
  if (!googleIsAvailable()) return { ok: false, error: 'Not available in this app version' };
  if (!clientId) return { ok: false, error: 'Google sign-in is not configured' };
  try {
    if (googleInitializedFor !== clientId) {
      await GoogleSignIn.initialize({ clientId });
      googleInitializedFor = clientId;
    }
    const result = await GoogleSignIn.signIn();
    if (!result || !result.idToken) return { ok: false, error: 'Google sign-in failed — please try again' };
    return { ok: true, idToken: result.idToken };
  } catch (err) {
    if (err && err.code === GoogleErrorCode.SignInCanceled) return { ok: false, cancelled: true };
    return { ok: false, error: (err && err.message) || 'Google sign-in failed' };
  }
}

// Saves a video Blob directly into the iOS Photos library — built for the
// Engineers video-walkthrough feature, whose generic navigator.share()
// save path (the same one every other export on the site already uses)
// turned out not to reliably offer a "Save Video" destination for a Blob
// inside this app's WKWebView, unlike it does for images. Pure Blob/File
// objects can't cross the native bridge directly, so this writes the
// video to the app's cache directory first (as base64, the bridge's only
// transfer format) and hands the resulting file:// URI to the native
// plugin, which is the only part that actually needs one.
async function saveVideo(blob, filename) {
  if (!window.isCapacitorApp) return { ok: false, error: 'Not available outside the iOS app' };
  try {
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(reader.error || new Error('Could not read the video data'));
      reader.readAsDataURL(blob);
    });
    const written = await Filesystem.writeFile({ path: filename, data: base64, directory: Directory.Cache });
    try {
      await LamsaMediaPlugin.saveVideo({ path: written.uri });
      return { ok: true };
    } finally {
      // Best-effort cleanup — the video's already either saved to Photos
      // or the save failed and got reported above either way, so a
      // leftover cache file here is never something the caller needs to
      // know about or retry over.
      Filesystem.deleteFile({ path: filename, directory: Directory.Cache }).catch(() => {});
    }
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'Could not save the video' };
  }
}

window.LamsaIAP = { init, purchase, restorePurchases, requestReview };
window.LamsaAppleSignIn = { signIn: appleSignIn };
window.LamsaGoogleSignIn = { isAvailable: googleIsAvailable, signIn: googleSignIn };
window.LamsaMedia = { saveVideo };
