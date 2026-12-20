// Batch 4 release-config check (read-only; never prints secret values).
// Exit 1 on hard failures. Run before any release build:
//   node scripts/release-check.mjs
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const mobileRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const androidRoot = join(mobileRoot, 'android');
const errors = [];
const warnings = [];
const ok = (msg) => console.log(`  ok    ${msg}`);
const warn = (msg) => { warnings.push(msg); console.log(`  warn  ${msg}`); };
const fail = (msg) => { errors.push(msg); console.log(`  FAIL  ${msg}`); };

const read = (p) => readFileSync(p, 'utf8');

// --- Identity / version -----------------------------------------------------
const gradle = read(join(androidRoot, 'app', 'build.gradle'));
const vc = gradle.match(/versionCode\s+(\d+)/)?.[1];
const vn = gradle.match(/versionName\s+"([^"]+)"/)?.[1];
console.log(`version: code=${vc} name=${vn}`);
if (!vc || !vn) fail('versionCode/versionName not found in build.gradle');

// --- Manifest ---------------------------------------------------------------
const manifest = read(join(androidRoot, 'app', 'src', 'main', 'AndroidManifest.xml'));
if (/android:debuggable\s*=\s*"true"/.test(manifest)) fail('manifest sets debuggable=true');
else ok('manifest does not force debuggable (release buildType defaults false)');
if (manifest.includes('android:allowBackup="true"')) fail('allowBackup=true would back up WebView tokens/local data');
else ok('allowBackup is off');
if (manifest.includes('android:usesCleartextTraffic="true"')) fail('cleartext traffic enabled');
else ok('cleartext not enabled (targetSdk default denies)');

// --- Branding assets ---------------------------------------------------------
for (const rel of [
  'app/src/main/res/mipmap-xxxhdpi/ic_launcher.png',
  'app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png',
  'app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png',
  'app/src/main/res/drawable-port-xxxhdpi/splash.png',
  'app/src/main/res/drawable-v24/ic_launcher_foreground.xml',
]) {
  const p = join(androidRoot, rel);
  if (existsSync(p) && statSync(p).size > 0) ok(`asset ${rel}`);
  else fail(`missing/empty asset ${rel}`);
}

// --- Dev-only config must not ship in release --------------------------------
// Deliberate exception: KASSIST_ALLOW_DEMO_AUTH=1 (set only by the release
// workflow's demo-login build; operator-accepted risk, 2026-12-20) downgrades
// these failures to a loud warning. Without it the gate stays hard.
const demoAllowed = process.env.KASSIST_ALLOW_DEMO_AUTH === '1';
if (demoAllowed) warn('KASSIST_ALLOW_DEMO_AUTH=1 — demo login deliberately enabled in this release build');
for (const [label, p] of [
  ['source config', join(mobileRoot, 'public', 'config.js')],
  ['built assets config', join(androidRoot, 'app', 'src', 'main', 'assets', 'public', 'config.js')],
]) {
  if (!existsSync(p)) { warn(`${label} not found (${p})`); continue; }
  const cfg = read(p);
  if (/"demoAuth"\s*:\s*true/.test(cfg)) {
    if (demoAllowed) warn(`${label} has demoAuth=true (allowed by KASSIST_ALLOW_DEMO_AUTH=1)`);
    else fail(`${label} has demoAuth=true — re-sync with production env before release`);
  } else ok(`${label} demoAuth off/absent`);
  if (/"demoPassword"/.test(cfg)) {
    if (demoAllowed) warn(`${label} contains a demoPassword (allowed by KASSIST_ALLOW_DEMO_AUTH=1)`);
    else fail(`${label} contains a demoPassword`);
  }
}

// --- Signing readiness (env presence + file existence only) ------------------
const ksPath = process.env.KASSIST_KEYSTORE_PATH;
if (!ksPath) warn('KASSIST_KEYSTORE_PATH unset — release build will be UNSIGNED (expected until operator supplies keystore)');
else if (!existsSync(ksPath)) fail('KASSIST_KEYSTORE_PATH set but file does not exist');
else ok(`keystore file present (${ksPath})`);
for (const name of ['KASSIST_KEYSTORE_PASSWORD', 'KASSIST_KEY_ALIAS', 'KASSIST_KEY_PASSWORD']) {
  if (ksPath && !process.env[name]) fail(`${name} unset while keystore path is set`);
}
if (!existsSync(join(androidRoot, 'app', 'google-services.json'))) {
  warn('google-services.json absent — push notifications plugin stays inert (no FCM delivery)');
}

// --- SDK levels ---------------------------------------------------------------
const vars = read(join(androidRoot, 'variables.gradle'));
for (const key of ['minSdkVersion', 'targetSdkVersion', 'compileSdkVersion']) {
  console.log(`  info  ${key} = ${vars.match(new RegExp(`${key}\\s*=\\s*(\\d+)`))?.[1]}`);
}

console.log(`\nrelease-check: ${errors.length} failure(s), ${warnings.length} warning(s)`);
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
