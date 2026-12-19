# Batch 4 — Android Release Preparation: report

Date: 2026-12-19 · Scope: `apps/mobile` release readiness only.
Boundaries honoured: no auth/API/backend/workflow changes, no AWS changes or
deploys, no new features, no schema changes, Batch 3 evidence untouched, no
final release build produced (verification build only, discarded — see
"Build verification"). Batch 5 feature files were not touched.

## Status: PARTIALLY COMPLETE

Release configuration, branding, permission posture, and signing path are
prepared and verified as far as they can be without operator-held signing
credentials. The batch cannot be fully COMPLETE until the operator supplies
the release keystore (see "Signing readiness") and Batch 5 integration lands
(the final signed production-config build is gated on Batch 5 by design).

## Release configuration summary

| Item | Value | Source |
|---|---|---|
| Application ID | `io.kassist.app` | `capacitor.config.json`, `build.gradle` namespace/applicationId |
| App name | `K-Assist` | `capacitor.config.json`, `values/strings.xml` |
| versionCode / versionName | `1` / `1.0.0` (name bumped from `1.0` in Batch 4) | `android/app/build.gradle` |
| minSdk / targetSdk / compileSdk | 26 / 37 / 37 | `android/variables.gradle` |
| Capacitor | 9.2.0 (core/android/cli), plugins camera/filesystem/network/push/app 9.x | `apps/mobile/package.json` |
| WebView origin | `https://localhost` (`androidScheme: https`), mixed content off | `capacitor.config.json` |
| Release buildType | `minifyEnabled true` + stock ProGuard template (Capacitor AAR consumer rules apply) | `build.gradle`, `proguard-rules.pro` |
| Debuggable | Not set in manifest; release default `false` (verified via `aapt` on verification build) | — |
| Backup | `android:allowBackup="false"` (Batch 4 change; was `true`) | `AndroidManifest.xml` |
| Cleartext | Not enabled; targetSdk default denies | manifest review |

## Branding (Batch 4)

- Adaptive icon already carried the brand vector (yellow bag + white handle,
  `drawable-v24/ic_launcher_foreground.xml`) on brand blue `#1F74BA`
  (`values/ic_launcher_background.xml`).
- Legacy PNG mipmaps and all splash PNGs still showed stock Capacitor art.
  Regenerated in brand colours (full-bleed `#1F74BA`, `#F8D706` bag, white
  handle; splash adds the "K-Assist" wordmark) at every density, canvas
  sizes preserved. Reproducible via `scripts/generate-brand-assets.ps1`.
- Splash theme (`AppTheme.NoActionBarLaunch` → `@drawable/splash`) and
  `core-splashscreen` dependency were already wired; unchanged.

## Android compatibility findings

- **Permissions (lean, justified):** INTERNET (API), RECORD_AUDIO +
  MODIFY_AUDIO_SETTINGS (push-to-talk voice), CAMERA (photo flows; system
  picker for gallery — no broad storage permission), POST_NOTIFICATIONS
  (Android 13+ runtime). Camera/microphone features declared
  `required="false"` so non-camera devices are not excluded.
- **minSdk 26** keeps the adaptive-icon path on every supported device;
  legacy PNGs regenerated anyway for completeness/tooling.
- **targetSdk/compileSdk 37** is ahead of Play Console's current upload
  floor (verify the exact accepted target at upload time; if Play rejects
  37 as not-yet-released, align `variables.gradle` then — deliberately not
  changed here to avoid behavioural churn before Batch 5).
- **Edge-to-edge** already enabled in `MainActivity` (`EdgeToEdge.enable`),
  matching targetSdk 35+ behaviour.
- **Push notifications inert:** `google-services.json` is absent, so the
  Capacitor template skips the FCM plugin; the app runs, delivery does not.
  Dropping the Firebase file into `android/app/` is the only step needed.
- **R8/minify on:** runtime behaviour under R8 was smoke-verified on the
  throwaway-signed verification build (below); re-verify after the Batch 5
  production sync before publishing.

## Development-only settings review

`scripts/release-check.mjs` (new, read-only) currently **hard-fails** on
this tree, correctly: `public/config.js` and the built assets config both
carry `demoAuth=true` + `demoPassword` from the Batch 3 dev sync. The final
release build must re-run `android:sync` with production env (real API URL,
real Cognito pool/client, `KASSIST_DEMO_AUTH` unset) and pass this check.
Also verified: no `android:debuggable` override, no cleartext opt-in, no
literal signing passwords in Gradle, sync script stays credential-free
(existing `android.test.mjs` pins retained + Batch 4 additions: 33 pass).

## Signing readiness and missing prerequisites

- Gradle already supports **env-only signing**: `KASSIST_KEYSTORE_PATH`,
  `KASSIST_KEYSTORE_PASSWORD`, `KASSIST_KEY_ALIAS`, `KASSIST_KEY_PASSWORD`
  (`android/app/build.gradle` lines 25–45). Without them the release build
  is unsigned by design.
- **Missing (operator action):** the release/upload keystore itself. No
  `.jks`/`.keystore`/`keystore.properties` exists in the repo (searched),
  and none was generated for delivery. Create it once, outside the repo,
  per `docs/ANDROID_BUILD.md` (`keytool -genkeypair …`), back it up
  offline, and export the four env vars at final-build time. Losing this
  keystore permanently blocks updates to the same listing.
- **Credential hygiene added:** `*.jks`, `*.keystore`, `keystore.properties`
  now ignored at repo root and in `apps/mobile/.gitignore`.
- Verification-only throwaway keystore: generated under `%TEMP%` for the
  build check below, used once, and deleted. It is not the release key and
  no artifact signed with it is retained.

## Build verification

- Method: `gradlew assembleRelease` with the four signing env vars pointing
  at the throwaway TEMP keystore (never in the repo). Result: **BUILD
  SUCCESSFUL** (cold R8 build, 21m 56s — first R8/toolchain warm-up on this
  machine; subsequent builds should be minutes). Verification APK only;
  deleted after inspection per the Batch 5 gate.
- `apksigner verify --verbose --print-certs`: **Verifies** (v2 scheme,
  1 signer, RSA-2048, DN `CN=K-Assist Batch4 Verification (throwaway)`).
  This proves the env→Gradle→sign path works; it says nothing about the
  real release key, which does not exist yet.
- `aapt dump badging`: `io.kassist.app`, versionCode 1, versionName 1.0.0,
  minSdk 26, targetSdk 37, label `K-Assist`, launchable
  `io.kassist.app.MainActivity`, **no debuggable flag**.
- Merged permissions in the release APK: manifest INTERNET, RECORD_AUDIO,
  MODIFY_AUDIO_SETTINGS, CAMERA, POST_NOTIFICATIONS **plus** plugin/library
  contributions ACCESS_NETWORK_STATE, WAKE_LOCK,
  `com.google.android.c2dm.permission.RECEIVE`, and the app's own
  `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`. No storage permissions.
- Assets check: `assets/public/config.js` present (dev-synced for the
  verification build — expected; the production re-sync + release-check
  gate above applies to the real release build).
- Emulator smoke (R8 runtime): verification APK uninstalled the debug build
  (signature lineage differs), installed, and launched — splash and
  onboarding rendered (screenshot inspected during this batch), proving
  the minified build boots. The debug-signed Batch 3 APK was then
  reinstalled to restore the emulator. Full in-app regression (login
  journey) on the R8 artifact remains a Batch 5 gate item after the
  production-config sync.

## Install & upgrade instructions (for the eventual signed RC)

```powershell
# Fresh install (sideload APK; Play route uses the AAB instead)
adb install app-release.apk

# Upgrade: ONLY with the same signing key as the installed build
adb install -r app-release.apk        # keeps app data

# Signature changed (e.g. debug -> release): uninstall first (data resets)
adb uninstall io.kassist.app
adb install app-release.apk
```

- Play Store: upload the **AAB** (`bundleRelease`); enrol in Play App
  Signing with the upload keystore above. Version code must increase on
  every upload (`defaultConfig.versionCode`).
- `allowBackup=false`: Android backup/restore will not carry app data or
  sessions to a new device; same-key in-place upgrades keep data.
- Keep the emulator/device debug lineage separate from release lineage;
  never mix signing keys within one install channel.

## Release notes (RC preparation, pending Batch 5 production sync)

- K-Assist 1.0.0 release candidate preparation (Batch 4): branded launcher
  icon + splash, backup hardening, env-driven release signing, release
  configuration checks. No user-facing feature changes in this batch.
- Carries forward the Batch 3 grocery retailer/supplier/staff flows against
  the deployed dev backend (demo OTP) until the production sync +
  operator-supplied DLT/EUMS values land.

## Known limitations

- No production signing key exists yet (operator action, above); no signed
  release artifact is retained or claimed by this batch.
- Tree config is dev-synced (`demoAuth` + demo password): the production
  sync + `release-check` pass is a hard gate for the final build.
- Push notifications inert until `google-services.json` (FCM) is supplied.
- targetSdk 37 acceptance by Play Console to be confirmed at upload time.
- R8 was smoke-verified (boot/splash/onboarding) on a throwaway-signed
  build only; full journey regression on the production-signed artifact
  happens after Batch 5.
- Verification cold build took ~22 minutes (first R8/toolchain warm-up);
  budget accordingly for the first signed RC build.
- First launch of the R8 build on the loaded emulator took ~45s to render
  onboarding (process alive, no crash in logcat); subsequent launches
  should be fast — re-check on a quieter device before release sign-off.

## Changed files (Batch 4 only)

Modified:
- `.gitignore`, `apps/mobile/.gitignore` — keystore patterns
  (`*.jks`, `*.keystore`, `keystore.properties`).
- `apps/mobile/android/app/build.gradle` — `versionName "1.0"` → `"1.0.0"`.
- `apps/mobile/android/app/src/main/AndroidManifest.xml` —
  `allowBackup` true → false.
- `apps/mobile/android/app/src/main/res/mipmap-*/ic_launcher*.png` (15 files)
  and `res/drawable*/splash.png` (11 files) — regenerated brand assets.
- `apps/mobile/docs/ANDROID_BUILD.md` — Batch 4 addendum.
- `apps/mobile/test/android.test.mjs` — one release-hardening test (33 pass).

New:
- `apps/mobile/scripts/generate-brand-assets.ps1`
- `apps/mobile/scripts/release-check.mjs`
- `infra/docs/batch-4-report.md` (this file)

Created for verification, then deleted: throwaway keystore + verification
APK/AAB outputs (TEMP + `android/app/build/outputs/`), smoke screenshots.
Not touched: `apps/mobile/public/*` feature code, `services/`, `infra/lib`,
`db/`, AWS resources. Batch 3 debug APK remains at
`apps/mobile/dist/k-assist-debug.apk` and was reinstalled on the emulator
after the smoke test.
