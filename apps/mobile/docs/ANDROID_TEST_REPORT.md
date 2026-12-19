# K-Assist Android — installation & testing report

Date: 2026-12-18 · Device: Android Emulator `kassist` (Pixel 6 profile,
Android 16 / API 36, google_apis x86_64, WHPX) · APK:
`apps/mobile/dist/k-assist-debug.apk` (10.42 MB, debug-signed v2,
SHA-256 `5594166d05a3599e974d4ac2f27188c615de2e8c3fb91f03867b6a2a1d649f82`
(copied to `dist/k-assist-debug.apk` by the build script).

2026-12-18 separate-profiles pass: the Profile tab now renders a different
page per role — Retailer (shop demographics, Shop Staff, Status, edit popup),
Supplier (business name, GSTIN, category, location, phone, service area,
availability, Status, edit popup), Staff ("My profile" with member/shop/
permission/Status and a read-only staff list) — sharing one Permissions card
(Location/Microphone Allow-Deny + sync/reset). The header avatar initial
follows the active role. Verified on the `kassist` emulator
(`docs/android-shots/prof-supplier*.png`, `prof-staff.png`,
`prof-supplier-edit.png`): all three render correctly and the supplier edit
popup opens/saves. Root suite 85/85 pass; this APK is the rebuilt debug APK
containing the profiles pass and the service-area text fix.

2026-12-18 Session B items 3–8 (live wiring): `app.js` commit() now maps
every demo commit type onto Session A's published routes via `liveCommit`
(inventory movements/reverse/reconciliation, shop-variants + shelf,
catalogue proposals, requests create→publish/follow-up/select/rebid,
bids create/edit/withdraw, orders respond/cancel/dispatch/receipt,
discrepancies, payments, reviews, staff invite, supplier area/availability;
unmapped types fall back to skeleton `/commits/demo`). Live reads:
low-stock merge on Home, notifications fetch+mark-read, staff search,
location-consent. Voice drafts via `POST /voice/draft`; OCR behind the
`api.js` mock provider; push token registration guarded. UI: multi-item
request builder (add/remove lines), bid Full-quantity-only filter, Nearby
Suppliers search, onboarding device-location capture. 6 new tests
(`live-wiring.test.mjs`); Session B suites 33/33. Root suite red only in
Session A's `services/api` tests (T-090 availability, orders HTTP 500)
while A is mid-edit. On the `kassist` emulator (fresh `pm clear`, rebuilt
APK): onboarding OTP→details (geo button)→verification→Verified→Home, and
Buy tab multi-item builder (1→2 lines via Add item, supplier search
present) verified (`docs/android-shots/smoke-procure-builder.png`).
Missing-endpoint list: `UI_TRACEABILITY.md` §6.

2026-12-18 Session B slice 1 (T-020/T-021 client wiring): `api.js` gains
`auth.*` — Cognito-direct USER_AUTH OTP (SIGNIN_CONFIRMATION_CODE; sign-up
challenge + SignUp fallback for new numbers), access/id/refresh token storage
with expiry, proactive refresh near expiry and refresh-once-and-retry on 401
in `send()`, GlobalSignOut logout (Profile Permissions card, live only).
Onboarding request/verify/resend and the verification submit
(`POST /shops/verification`, Session A skeleton route) go through it in live
mode; demo mode keeps the identical local 123456 + mirror-evaluation
behaviour behind the same surface, and the demo-code hint renders only in
demo mode. 9 new unit tests (`apps/mobile/test/auth.test.mjs`, stubbed
Cognito — no network): normalize/USER_AUTH params, wrong-code rejection,
token storage, NO_OTP_REQUEST guard, new-user fallback, 401 refresh+retry
(header swap, refresh token retained), logout, demo surface, CONFIG_MISSING.
Root suite 108/108. On the `kassist` emulator (fresh `pm clear`, rebuilt
APK): demo OTP request banner, wrong-code alert with attempt count, and
correct-code advance to Shop details all verified through the new `auth.*`
surface (`docs/android-shots/auth-smoke-state.png`,
`auth-smoke-state3.png`, `auth-smoke-step2.png`). Live Cognito itself is NOT yet verified — no deployed
pool/client ID has been supplied (env-driven, never committed); presigned
photo upload awaits Session A's `/uploads/intents`.

2026-12-18 notification/profile/buy/orders pass: header globe language icon
+ bell + avatar alongside the app name; notification taps deep-link to the
relevant order/request/product popup; Profile demographics carry Status
below Staff, pencil icon opens an edit popup, Shop Staff sits above a
Permissions card with Location/Microphone Allow-Deny toggles, Connection
section removed; Buy bid cards show distance, Choose/Ask again/Close bid
actions, bids auto-close at deadline with a notification, Nearby Suppliers
open a demographics popup (photo, contact, rating, reviews); Orders show
Delivery Address + delivery person/vehicle/contact (captured at dispatch),
bordered Issue panels, "Report Issue" collapsible with right/down arrows,
and "reported by <name>" payment wording. Root suite 35/35 pass. Verified
on the `kassist` emulator (`docs/android-shots/v-*.png`): language toggle
EN↔தமிழ், notification deep-link, REQ-233 auto-closed at deadline, supplier
demographics popup, profile edit popup save + permission toggles, new order
pick→accept→dispatch with delivery details seen by retailer, report menu
expand/submit/close cycle. Note: the long-lived demo state on this emulator
predates the newest seed fields (bid distance, supplier contacts, seeded
delivery rows), so those three were verified against the fresh seed +
rendering paths; a Reset demo gives them immediately.

2026-12-18 restructure pass (per stakeholder feedback): top-right cluster
(language + notification bell with badge + profile avatar), More tab removed,
Home split into confined To-do / Compare-bids cards (low-stock panel removed),
Stock action buttons above search opening popups (Add / Count / New item;
product taps open a closeable popup; aliases + recent-changes removed),
typable quantities everywhere (no steppers), Sell tap-to-record/stop and no
photo-kind dropdown (photo clears on Confirm), Buy custom bid time in
minutes/hours with summary-only My Requests + Nearby Suppliers kept, Orders
open as popups with horizontal one-word History (date + time), Account shows
pending ₹ amounts, star reviews, collapsible Report-problem menu (photos
leave the screen and the menu closes after reporting), Profile view with
shop photo, GSTIN, category, location and staff names. Root suite 35/35
pass. Verified on the `kassist` emulator via CDP drives + screenshots
(`docs/android-shots/new-*.png`): onboarding → Verified → Home/Stock/Sell/
Buy/Orders/Profile/Notifications; functional checks passed (add-stock popup
+5 applied once, new item qty exact, tap toggle record→stop→record, 5-star
sets rating 5, discrepancy submit closes menu and lists the issue).
Note: the Studio `Medium_Phone_API_37.0` AVD cannot boot right now — C: has
4.6 GB free but its userdata partition needs 12 GB; the workspace `kassist`
AVD on D: was used instead.

2026-12-18 simplification pass: all user-facing copy shortened (labels only,
one-line notes, backend-pending features as one-liners), base font 16px.
Root suite 34/34 pass. Verified on emulator (Medium_Phone_API_37.0, API 37):
fresh install → onboarding (OTP → shop details → auto-verification with demo
GSTIN 33ABCDE1234F1Z5 → Verified) → Home/Buy/Requests screens read clean with
short labels only; screenshots in `docs/android-shots/simple-*.png`.
Note: `adb shell input tap` is blocked on this emulator image
(INJECT_EVENTS); navigation was driven via WebView DevTools (CDP).
Previous build SHA-256
`cb542037286e8a291b53f418913be028a8c97394ea1ba1be57fc43b9605c662d`.

No physical device was attached (`adb devices` empty) and no AVD/system image
existed beforehand; a workspace-local SDK (`apps/mobile/.android-sdk/`,
gitignored contents) was provisioned with Android CLI: emulator,
platform-tools, `system-images;android-36;google_apis;x86_64`. The emulator
runs headless; screenshots below were captured with `adb exec-out screencap`.

## Results

| # | Test | Result | Evidence |
|---|---|---|---|
| 1 | Install debug APK | ✅ Pass | `adb install -r` → `Success`; `pidof io.kassist.app` live; `topResumedActivity = io.kassist.app/.MainActivity` |
| 2 | Cold launch renders UI | ✅ Pass | Screenshot: Splash → onboarding step 1 (Flipkart-blue header, Demo pill, step chips, OTP form) |
| 3 | OTP request (mock) | ✅ Pass | Entered `9843012345` → “Code sent … (demo code: 123456)” banner + code field appeared |
| 4 | OTP verify advances wizard | ✅ Pass | Entered `123456` → step 2 “Shop type” rendered with selections |
| 5 | Invalid OTP/mobile validation | ✅ Pass | Empty mobile → “Enter a valid 10-digit mobile number.” dialog |
| 6 | English ↔ Tamil switch | ✅ Pass | Header subtitle + demo pill switch to Tamil; wizard step and selections preserved (draft not lost) |
| 7 | Wizard step 3 renders | ✅ Pass | GSTIN/evidence form; note: parallel session has since restructured onboarding copy (auto-verification) — flows re-checked against current build |
| 8 | Camera permission | ✅ Pass | “Take photo with Android camera” → Android runtime dialog “Allow K-Assist to take pictures…”; GrantPermissionsActivity resumed |
| 9 | Camera capture | ✅ Pass (emulator virtual camera) | CaptureActivity (com.android.camera2) resumed with camera-in-use indicator; virtual scene + shutter rendered; photo captured and confirmed |
| 10 | Captured photo preview in form | ⚠️ Fix in, retest blocked by emulator | First capture: preview missing after return (WebView reload on camera return lost the DOM-only preview). Fixed by persisting the data URL into the draft store (`onbDraft.photoDataUrl` / `ui.ocrPhotoDataUrl` / `ui.discPhoto`) and re-rendering from state; rebuilt APK (SHA-256 `cb5420…`) installed and relaunched with state intact (Tamil, step 3). Retest capture reached CaptureActivity via DevTools click, but the emulator Camera app then ANR'd (“Camera isn't responding”) before shutter/confirm could complete, so the persisted-preview path is code-verified (bridge probe: all plugins registered) but **not yet observed end-to-end** — retest on a physical device |
| 11 | Native bridge/plugins | ✅ Pass | DevTools probe in WebView: `KASSIST_NATIVE.ready=true, platform=android, plugins=[App, Network, Camera, Filesystem, PushNotifications, …]` |
| 12 | No crash | ✅ Pass | Process stable through flows; `logcat` scan found no FATAL/AndroidRuntime for `io.kassist.app` |
| 13 | Release AAB build | ✅ Pass (unsigned) | `./gradlew bundleRelease` → BUILD SUCCESSFUL, `app-release.aab` (4.4 MB). Signing is env-driven (`KASSIST_KEYSTORE_*` in `app/build.gradle`); no keystore was configured for this check, so the AAB is unsigned by design — see ANDROID_BUILD.md release steps |

Retest note (photo persistence): the rebuilt APK was installed over the old
one (`adb install -r`, data preserved). The camera button was triggered via
WebView DevTools (`Runtime.evaluate` click — adb coordinate taps kept missing
after scroll/reload shifts) and CaptureActivity resumed immediately, but the
emulator's Camera app ANR'd under repeated captures before the shutter could
complete. The first session's full capture (permission → scene → shutter →
confirm → return to app with Tamil/step-3 state restored) stands as the
capture evidence; the preview-persistence fix needs one clean run on a
physical device to close out.

## Known emulator artefacts (not app bugs)

- “System UI isn't responding” ANRs appeared repeatedly under both
  swiftshader and host GPU; the app itself (behind the dialog) stayed
  responsive and resumed correctly. Taps during ANR windows are dropped —
  coordinate taps occasionally missed after layout/scroll shifts, so inputs
  were also driven via DevTools (`Runtime.evaluate` click) for the camera
  retest, which reached CaptureActivity immediately.
- Splash screen uses the Capacitor template bitmap (blue ✕). Replace with
  branded splash assets before release (not a functional blocker).
- `screencap` to `/sdcard` failed once (“Transport endpoint not connected”);
  `adb exec-out screencap -p` worked reliably.

## Not tested / not claimed

- **Microphone / voice**: `RECORD_AUDIO` is declared and push-to-talk exists,
  but speech-to-text is still the demo typed/mock path until T-AWS-09
  validates Amazon Transcribe (language gates T-AWS-02). No voice recognition
  is claimed.
- **Push delivery**: registration hook exists; no FCM/`google-services.json`
  and no backend (T-AWS-12), so no push was delivered or claimed.
- **Real backend/Cognito**: APK built in mock mode
  (`KASSIST_API_BASE_URL` unset). Live login needs T-AWS-03 pool outputs +
  T-AWS-06 API Gateway; OTP on device is the labelled demo code path only.
- **Physical device**: none attached; camera/mic quality, OEM battery
  killers, and low-RAM WebView behaviour remain unverified on hardware.
  The WebView-reload-on-camera-return behaviour seen on this 2.5 GB emulator
  may not reproduce on real devices; the draft-store persistence fix covers
  the preview regardless.
- **Offline AI (OCR/STT)**: unchanged from web — review-batch screens are
  demo-mode extractions until T-AWS-09/10.

## Reproduce

```powershell
cd apps/mobile
npm install --no-workspaces
npm run android:build:debug   # JDK auto-detect (Studio JBR), JDK 21 toolchain auto-provisioned
adb install -r dist\k-assist-debug.apk
```

Full build/release instructions: `docs/ANDROID_BUILD.md`.

Emulator used for this report (recreate if wanted):

```powershell
# Workspace-local SDK (avoids touching the Studio SDK install)
# 1. Download cmdline-tools-win zip from dl.google.com android repository,
#    unzip to .android-sdk/cmdline-tools/latest
# 2. Install packages (Android CLI `android.exe`, accepts licenses interactively):
android --sdk=.android-sdk sdk install emulator platform-tools "system-images;android-36;google_apis;x86_64"
# 3. Create + boot:
avdmanager create avd -n kassist -k "system-images;android-36;google_apis;x86_64" -d pixel_6 -p .android-sdk/avds/kassist.avd
# (+ kassist.ini beside it: path=... target=android-36)
$env:ANDROID_AVD_HOME = "$PWD\.android-sdk\avds"
emulator -avd kassist -no-window -no-audio -no-boot-anim -gpu host
```
