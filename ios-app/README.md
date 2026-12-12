# Lamsa — iOS app (Capacitor wrapper)

**Status: approved and live on the App Store.** The risks below are kept
as a record of what had to be resolved before that approval, not as
open items.

A thin native shell around the live site (`https://lamsa-ai.com` — see
`capacitor.config.json`'s `server.url`). There's no local web content to
build or keep in sync: the app always loads the real, current site, so a
new app build is only needed for icon/splash/native-config changes, not
for ordinary site updates.

## What's here

- `ios/App/` — the generated Xcode project (`App.xcodeproj` — Swift Package
  Manager, not CocoaPods; there's no `.xcworkspace`).
- `resources/` — the 1024×1024 source icon and splash screens
  `@capacitor/assets` generated the real asset catalogs from.
- `../codemagic.yaml` (repo root — Codemagic only auto-detects it there,
  not inside a subfolder) — a cloud build pipeline (no Mac needed on your
  end). It sets `working_directory: ios-app` so every build step still
  runs from here.

## Building without a Mac: Codemagic

1. Go to https://codemagic.io, sign up, and connect this GitHub repo.
2. Codemagic will detect the repo root's `codemagic.yaml` and offer the
   **ios-release** workflow.
3. Under the app's **Code signing** settings in Codemagic, connect your
   Apple Developer account (Apple ID + an App Store Connect API key you
   generate in App Store Connect → Users and Access → Keys). Codemagic
   handles certificate/profile creation automatically from there — you
   never need Xcode yourself.
4. Under **Publishing → App Store Connect**, add that same API key so
   Codemagic can upload the build to TestFlight automatically
   (`submit_to_testflight: true` in `codemagic.yaml`; flip
   `submit_to_app_store` to `true` once you're ready for a real release
   instead of just a TestFlight build).
5. Start a build. Codemagic runs `npm ci && npx cap sync ios`, builds the
   `.ipa`, signs it, and uploads it — all in the cloud.

## App Store policy risks — resolved before submission

These weren't code bugs; they were Apple App Store policy questions that
needed a decision before the app could pass review. All resolved — the
app has since been approved and is live.

1. **Payments — Engineers plan and credit packs both go through real
   Apple In-App Purchase on iOS.** Every paid plan (Engineers $300/year,
   and the weekly/monthly credit packs) routes through RevenueCat (see
   `iap-bridge/`, `api/_stripe.js`'s `APPLE_IAP_PLANS`, and the
   `sync_apple_entitlement` action in `api/me.js`), satisfying guideline
   3.1.1 for all of them — no plan links out to an external Stripe
   Checkout page on iOS anymore. All 5 checkout call sites
   (`lamsa-bilingual.html`, `rearrange.html`, `inspirations.html`,
   `design-3d.html`, and the Engineers app's `client.js` +
   `PhotoRealModal.jsx`) branch on `window.isCapacitorApp` to use
   `window.LamsaIAP` instead of the Stripe redirect. Web and Android are
   unaffected either way — both keep using Stripe for everything, gated
   by `window.isCapacitorApp` being false there.

   **One-time manual setup this needed** (code alone wasn't enough):
   - App Store Connect → Subscriptions: the Paid Apps Agreement signed,
     subscription group "Lamsa Engineers" with product
     `com.lamsaai.app.engineers.annual` ($300/year, 14-day free trial),
     and a second group "Lamsa Credits" with
     `com.lamsaai.app.credits.weekly` / `com.lamsaai.app.credits.monthly`.
   - A RevenueCat account/project connected to App Store Connect, with an
     entitlement mapped to each of those three products.
   - Three Vercel environment variables: `REVENUECAT_PUBLIC_SDK_KEY`
     (client-safe, served via `/api/me?view=config`),
     `REVENUECAT_SECRET_API_KEY` (server-side REST calls),
     `REVENUECAT_WEBHOOK_SECRET` (must match RevenueCat's configured
     webhook Authorization header exactly — point RevenueCat's webhook at
     the existing `/api/stripe-webhook` URL; it now handles both
     providers, see that file's `handleRevenueCatEvent`).

~~2. Google Sign-In / 3. Missing "Sign in with Apple"~~ — **fixed**:
confirmed via a real TestFlight install that Google's Identity Services
JS library does refuse to run inside this Capacitor WebView (blank
`accounts.google.com` page). `js/platform.js`'s `window.isCapacitorApp`
flag (mirrors the existing `window.isAndroidTWA` pattern) hides the
Google button entirely inside the iOS app shell — Google Sign-In is
untouched on the regular website, and no native Google plugin is planned.

Apple Sign-In, unlike Google, now works natively in the app — **confirmed
working on a real device via TestFlight**: the "Sign in with Apple"
capability is enabled on the `com.lamsaai.app` App ID, and `iap-bridge/`
bundles `@capawesome/capacitor-apple-sign-in` (pure SPM, same as the
RevenueCat plugin above) into `window.LamsaAppleSignIn`, used by
`lamsa-auth.html`'s `handleAppleButtonClick()` whenever `isCapacitorApp` is
true — native `AuthenticationServices` instead of the web AppleID JS SDK.
The returned identity token is verified server-side the same way as the
web flow (`api/_auth.js`'s `verifyAppleIdToken`, which now accepts either
the web Services ID or the app's own Bundle ID as a valid token audience).

Getting this working also required `ios/App/App/App.entitlements`
(declaring `com.apple.developer.applesignin`), wired in via
`CODE_SIGN_ENTITLEMENTS` in both build configs — enabling the capability on
the App ID in the Apple Developer Portal alone is **not** enough; without
an entitlements file in the Xcode project itself, the compiled binary's
code signature never actually carries it, and the native sign-in call
fails at runtime with `AuthorizationError` code 1000. Codemagic's
`xcode-project use-profiles` step applies whatever's in the provisioning
profile but doesn't fabricate an entitlements file the project never had.

## Saving a video to Photos: an in-house native plugin, not a published one

The Engineers video-walkthrough feature's "Save video" button originally
reused the same `navigator.share()` path every other export on the site
already uses — that works fine for images, but turned out not to
reliably offer a real "Save Video" destination for a Blob inside this
app's WKWebView, so a recorded walkthrough could finish and claim success
without ever actually landing in Photos.

The fix needed a native call straight into `PHPhotoLibrary`. The one
published Capacitor plugin for this, `@capacitor-community/media`, ships
a CocoaPods-only `.podspec` with no `Package.swift` — confirmed
empirically (`npm install` it, then `npx cap sync ios`): Capacitor's CLI
warns `does not have a Package.swift` / `not compatible with SPM` and
**silently drops it** from the generated `CapApp-SPM/Package.swift`
entirely, so the native code would never actually link, and calling it at
runtime would fail. Reintroducing CocoaPods just for this one plugin
wasn't worth it, so `../lamsa-media-plugin/` is a small in-house local
Capacitor plugin instead (its own proper `Package.swift`, referenced from
here via `"lamsa-media-plugin": "file:../lamsa-media-plugin"` in
`package.json` — `cap sync` picks up a local `file:` dependency exactly
the same way it does a real npm one). `iap-bridge/` registers its native
class directly (`registerPlugin('LamsaMedia')`, no JS import needed from
the plugin itself) and exposes `window.LamsaMedia.saveVideo(blob,
filename)`, which writes the blob to the cache directory via
`@capacitor/filesystem` first (a Blob can't cross the native bridge
directly) and then calls the plugin with that file's `file://` URI.

No new Info.plist entry was needed — `NSPhotoLibraryAddUsageDescription`
was already there (added earlier for saving generated designs) and reads
fine for this too. The web/Android path is unaffected: `saveVideo()`
no-ops outside `window.isCapacitorApp`, and the modal falls back to the
original `navigator.share()` flow if the native save ever fails for any
reason, rather than leaving the user stuck.
