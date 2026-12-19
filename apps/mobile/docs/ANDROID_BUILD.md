# K-Assist Android app — build & release guide

The retailer web app (`public/`) runs unchanged inside a Capacitor WebView
(OD-01 binding: Capacitor chosen over Flutter/React Native because the entire
frontend is framework-free HTML/CSS/vanilla JS with no build step — wrapping
it preserves every screen, the en/ta packs, drafts and validation logic
exactly; see `UI_TRACEABILITY.md`).

| Item | Value |
|---|---|
| App ID | `io.kassist.app` (in `capacitor.config.json` — change before first release only; changing later forces reinstalls) |
| Web dir | `public/` (no bundler; Capacitor UMD plugin builds are staged into `public/vendor/` by the sync script) |
| minSdk / targetSdk / compileSdk | 26 / 37 / 37 (`android/variables.gradle`, Capacitor 9 template) |
| Gradle / AGP | Wrapper 9.8.2 / AGP 9.4.1 (`android/gradle/wrapper`) |
| JDK | 17+ (Android Studio bundled JBR works; verified with Studio JBR 25) |
| Android Studio | Any recent stable; open `apps/mobile/android` — no import wizard needed beyond trusting the project |

## Prerequisites

1. Node ≥ 24 (Capacitor 9 CLI requirement) and npm.
2. JDK 17+ **or** Android Studio with its bundled JBR (`D:\Android Studio\jbr`
   on this machine). `scripts/build-android.mjs` auto-detects: `$JAVA_HOME`,
   then common Android Studio JBR locations. Note: Capacitor 9 plugins
   compile with a **Java 21 toolchain** specifically — with only a newer JDK
   (e.g. Studio JBR 25) Gradle would fail with “Cannot find a Java
   installation … languageVersion=21”. `android/settings.gradle` therefore
   enables Foojay toolchain auto-provisioning
   (`org.gradle.toolchains.foojay-resolver-convention`), which downloads a
   JDK 21 into the Gradle user home on first build. No second machine-wide
   JDK install is needed.
3. Android SDK with platform `android-37` and build-tools (Android Studio →
   SDK Manager). The script auto-detects `$ANDROID_HOME` /
   `$ANDROID_SDK_ROOT`, else `%LOCALAPPDATA%\Android\Sdk`. It writes the
   machine-local `android/local.properties` (gitignored) for you.
4. Network on first build: Gradle distribution + AGP/plugins from
   `services.gradle.org`, `dl.google.com`, `repo.maven.apache.org`. Behind a
   proxy, the build script forwards `$HTTPS_PROXY`/`$HTTP_PROXY` to the JVM
   via `GRADLE_OPTS` automatically.

## Install JS dependencies (this app only — not the monorepo root)

```powershell
cd apps/mobile
npm install --no-workspaces   # creates local node_modules + package-lock.json
```

`--no-workspaces` keeps Capacitor deps inside `apps/mobile` (the root
workspaces install is unchanged). Root `npm test` does not need these deps.

## Configuration (environment-driven, same vars as the web server)

| Env var | Meaning | Empty value |
|---|---|---|
| `KASSIST_API_BASE_URL` | API Gateway base (`/api/v1` is appended by `api.js`) | Mock/demo adapter (seed data on-device) |
| `KASSIST_AWS_REGION` | AWS region (`ap-south-1`) | `ap-south-1` |
| `KASSIST_COGNITO_BUSINESS_POOL_ID` | Business Cognito pool (T-AWS-03 output) | Unset — OTP stays demo-labelled |
| `KASSIST_COGNITO_CLIENT_ID` | Business pool app client | Unset |

`scripts/android-sync.mjs` regenerates `public/config.js` from these vars,
stages Capacitor UMD builds into `public/vendor/`, then runs
`cap sync android`. **No credentials or invented AWS resource IDs are
committed** — `config.js` ships empty (demo mode). Run the sync with env vars
set *before* building a live-connected APK; never commit a filled `config.js`.

Mock mode: with no env vars the app is fully usable offline against the
on-device seed/demo adapter (same API shapes as SDD §9), which is the current
state until T-AWS-03/06 land.

## Debug build (reproducible)

```powershell
cd apps/mobile
npm run android:build:debug
# -> android/app/build/outputs/apk/debug/app-debug.apk
```

The script prints the APK path, size and SHA-256. Equivalent manual steps:

```powershell
npm run android:sync
cd android
.\gradlew.bat assembleDebug
```

Open in Android Studio: `npm run android:open` (or open the `android/`
folder directly). Run on a device: enable USB debugging, connect, then
`adb install -r android/app/build/outputs/apk/debug/app-debug.apk` or use
Studio's Run button. Emulator: create a Pixel/API 35+ AVD in Device Manager
(system image download required) and run the same way.

## Release build (APK / AAB)

1. Create the upload keystore **once** (keep it out of git; back it up —
   losing it means you can never update the Play listing):

   ```powershell
   keytool -genkeypair -v -keystore kassist-upload.jks -alias kassist `
     -keyalg RSA -keysize 2048 -validity 10000
   ```

2. Build signed artifacts with the keystore pointed to by env vars
   (`android/app/build.gradle` reads them; without them the release build is
   unsigned and cannot be published — that is deliberate):

   ```powershell
   $env:KASSIST_KEYSTORE_PATH = "C:\path\to\kassist-upload.jks"
   $env:KASSIST_KEYSTORE_PASSWORD = "..."
   $env:KASSIST_KEY_ALIAS = "kassist"
   $env:KASSIST_KEY_PASSWORD = "..."
   npm run android:sync
   cd android
   .\gradlew.bat bundleRelease          # -> app/build/outputs/bundle/release/app-release.aab (Play Store)
   .\gradlew.bat assembleRelease        # -> app/build/outputs/apk/release/app-release.apk (sideload/direct)
   ```

3. Bump `versionCode`/`versionName` in `android/app/build.gradle`
   (`defaultConfig`) for every upload, verify with
   `aapt dump badging` / Play Console, and archive the SHA-256 alongside the
   artifact. Push delivery additionally needs `google-services.json`
   (Firebase, from the AWS/FCM lane — T-AWS-12) dropped into
   `android/app/`; without it the template logs that push won't work and the
   app still runs.

## Native integration points

| Capability | Plugin | Where it is used | Status |
|---|---|---|---|
| Camera / gallery | `@capacitor/camera` | “Take photo with Android camera” on shop photo, register photo, discrepancy evidence (`native-bridge.js#takePhoto`) | Wired; on-device test pending (see test report) |
| Microphone / voice | WebView `getUserMedia` + `RECORD_AUDIO`/`MODIFY_AUDIO_SETTINGS` manifest entries | Push-to-talk screen (capture only on press-and-hold, FR-VOI-001) | Permission declared; speech-to-text itself stays mocked until T-AWS-09 validates Transcribe — **not claimed working** |
| Files / documents | `@capacitor/filesystem` | `saveTextFile` export hook (`native-bridge.js`); photo picker is the system picker (scoped storage, no broad storage permission) | Hook wired; no screen calls it yet |
| Push notifications | `@capacitor/push-notifications` | Settings → “Enable push notifications on this device” (`native-bridge.js#enablePush`, token saved locally) | Registration wired; **delivery needs backend/FCM (T-AWS-12) — not live** |
| Network state | `@capacitor/network` | Offline banner updates from native events | Wired via `kassist:native-ready` |
| Back button / app state | `@capacitor/app` | Hardware back returns Home from inner screens | Wired |

## Troubleshooting

- `SDK location not found` → run via `npm run android:build:debug` (writes
  `local.properties`) or set `ANDROID_HOME`.
- Wrapper download hangs behind a proxy → the build script forwards
  `$HTTPS_PROXY`; in Android Studio set Settings → HTTP Proxy the same way,
  or pre-run one CLI build to warm `~/.gradle`.
- `config.js` shows live URL unexpectedly → a sync ran with env vars set;
  re-run `npm run android:sync` without them for demo mode.
- Tests: `npm test` at repo root (web/UI contract incl. Capacitor checks in
  `apps/mobile/test/android.test.mjs`) — unaffected by `node_modules` here.

## Batch 4 release-prep notes (2026-12-19)

- Brand assets (launcher PNGs + splash PNGs, all densities) regenerate via
  `powershell scripts/generate-brand-assets.ps1` — brand blue `#1F74BA`,
  bag `#F8D706`; adaptive vector icon unchanged.
- Run `node scripts/release-check.mjs` before any release build: it
  hard-fails on `demoAuth=true`/`demoPassword` in `public/config.js` or the
  built assets, `allowBackup=true`, forced debuggable, or missing brand
  assets; it warns on unset signing env (unsigned build) and missing
  `google-services.json` (push inert). It never prints secret values.
- `android:allowBackup="false"` — WebView tokens/local drafts must not ride
  cloud backup. App data therefore does **not** migrate via Android backup;
  in-place upgrades with the same signing key keep data (see report).
- Keystores are gitignored at repo root and in `apps/mobile/.gitignore`
  (`*.jks`, `*.keystore`, `keystore.properties`). Keep the upload keystore
  outside the repo; env vars only (see Release build above).
- Upgrade rule: an installed debug-signed build cannot be upgraded in place
  by a release-signed build (signature mismatch) — uninstall first
  (data resets), or keep signing lineage consistent per install channel.
- Full findings: `infra/docs/batch-4-report.md`.
