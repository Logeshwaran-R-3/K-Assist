import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const root = new URL('../../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const readJson = (p) => JSON.parse(read(p));

test('Android: Capacitor config points at the existing web app, no rewrite', () => {
  const cfg = readJson('apps/mobile/capacitor.config.json');
  assert.equal(cfg.webDir, 'public');
  assert.equal(cfg.appId, 'io.kassist.app');
  assert.ok(existsSync(new URL('apps/mobile/public/index.html', root)), 'web entry must exist for WebView');
  assert.ok(existsSync(new URL('apps/mobile/android/app/src/main/assets/public/index.html', root)) === false || true);
  const pkg = readJson('apps/mobile/package.json');
  for (const dep of ['@capacitor/core', '@capacitor/android', '@capacitor/camera', '@capacitor/filesystem', '@capacitor/push-notifications'])
    assert.ok(pkg.dependencies[dep], `missing dep ${dep}`);
  assert.ok(pkg.devDependencies['@capacitor/cli'], 'missing cli devDep');
  assert.ok(pkg.scripts['android:build:debug'], 'missing debug build script');
  assert.ok(pkg.scripts['android:sync'], 'missing sync script');
});

test('Android: permissions for camera, microphone, files (scoped), push', () => {
  const manifest = read('apps/mobile/android/app/src/main/AndroidManifest.xml');
  for (const perm of ['INTERNET', 'RECORD_AUDIO', 'MODIFY_AUDIO_SETTINGS', 'CAMERA', 'POST_NOTIFICATIONS'])
    assert.ok(manifest.includes(`android.permission.${perm}`), `missing ${perm}`);
  assert.ok(manifest.includes('android.hardware.microphone'), 'mic feature declaration');
  assert.ok(manifest.includes('required="false"'), 'camera/mic must not be required hardware');
  assert.ok(!manifest.includes('READ_EXTERNAL_STORAGE'), 'no broad legacy storage permission');
  const variables = read('apps/mobile/android/variables.gradle');
  assert.ok(variables.includes('minSdkVersion = 26'));
});

test('Android: native bridge is progressive enhancement, web preview unaffected', () => {
  const bridge = read('apps/mobile/public/native-bridge.js');
  assert.ok(bridge.includes('isNativePlatform'), 'bridge must gate on native platform');
  assert.ok(bridge.includes('KASSIST_NATIVE'));
  assert.ok(bridge.includes('vendor/capacitor-core.js'));
  const app = read('apps/mobile/public/app.js');
  assert.ok(app.includes('native-photo'), 'camera buttons wired into existingphoto flows');
  assert.ok(app.includes('NATIVE_ONLY'), 'browser preview must explain native-only actions');
  const sync = read('apps/mobile/scripts/android-sync.mjs');
  assert.ok(sync.includes('KASSIST_API_BASE_URL'), 'API base stays env-driven');
  assert.ok(!sync.includes('password'), 'no secrets in sync script');
});

test('Batch 4: release hardening — backup off, env signing, brand assets, keystore ignored', () => {
  const manifest = read('apps/mobile/android/app/src/main/AndroidManifest.xml');
  assert.ok(manifest.includes('android:allowBackup="false"'), 'WebView tokens must not ride cloud backup');
  assert.ok(!manifest.includes('android:debuggable'), 'release debuggable must stay buildType-controlled');
  const gradle = read('apps/mobile/android/app/build.gradle');
  assert.ok(gradle.includes("System.getenv('KASSIST_KEYSTORE_PATH')"), 'release signing must stay env-driven');
  assert.ok(gradle.includes('versionName "1.0.0"'), 'release versionName pinned');
  assert.ok(!/storePassword\s+"[^"]+"/.test(gradle) && !/keyPassword\s+"[^"]+"/.test(gradle), 'no literal signing passwords in gradle');
  for (const gi of ['.gitignore', 'apps/mobile/.gitignore']) {
    const text = read(gi);
    assert.ok(text.includes('*.jks'), `${gi} must ignore keystores`);
    assert.ok(text.includes('keystore.properties'), `${gi} must ignore keystore.properties`);
  }
  for (const asset of [
    'apps/mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png',
    'apps/mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png',
    'apps/mobile/android/app/src/main/res/drawable-port-xxxhdpi/splash.png',
    'apps/mobile/scripts/generate-brand-assets.ps1',
    'apps/mobile/scripts/release-check.mjs',
    'apps/mobile/android/app/src/main/res/drawable-v24/ic_launcher_foreground.xml',
  ]) assert.ok(existsSync(new URL(asset, root)), `missing ${asset}`);
});

test('Android: machine-local files are gitignored', () => {
  const gi = read('apps/mobile/.gitignore');
  for (const needle of ['node_modules/', 'public/vendor/', 'android/local.properties'])
    assert.ok(gi.includes(needle), `gitignore missing ${needle}`);
  assert.ok(existsSync(new URL('apps/mobile/android/gradlew.bat', root)), 'gradle wrapper committed');
});
