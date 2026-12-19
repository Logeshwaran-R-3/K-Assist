// Reproducible debug build: sync web assets, locate JDK 17+ (preferring the
// Android Studio bundled JBR) and the Android SDK, then run Gradle
// assembleDebug. Usage: npm run android:build:debug
// Env overrides: JAVA_HOME, ANDROID_HOME (or ANDROID_SDK_ROOT), GRADLE_USER_HOME,
// KASSIST_API_BASE_URL + KASSIST_COGNITO_* (baked into assets via android-sync).
import { existsSync, statSync, writeFileSync, createReadStream, copyFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';

function javaMajor(home) {
  if (!home) return 0;
  const exe = join(home, 'bin', isWin ? 'java.exe' : 'java');
  if (!existsSync(exe)) return 0;
  const r = spawnSync(exe, ['-version'], { encoding: 'utf8' });
  const m = `${r.stdout || ''}${r.stderr || ''}`.match(/version "(?:1\.)?(\d+)/);
  return m ? Number(m[1]) : 0;
}
function findJavaHome() {
  const candidates = [
    process.env.JAVA_HOME,
    'D:\\Android Studio\\jbr',
    'C:\\Program Files\\Android\\Android Studio\\jbr',
    join(process.env.LOCALAPPDATA || '', 'Programs', 'Android Studio', 'jbr'),
    'C:\\Program Files\\Java\\jdk-21',
    'C:\\Program Files\\Java\\jdk-17',
  ].filter(Boolean);
  for (const c of candidates) {
    const v = javaMajor(c);
    if (v >= 17) return { home: c, version: v };
  }
  return null;
}
function findAndroidHome() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk'),
  ].filter(Boolean);
  for (const c of candidates) if (existsSync(join(c, 'platforms'))) return c;
  return null;
}

const java = findJavaHome();
if (!java) { console.error('No JDK 17+ found. Install Android Studio (bundled JBR) or set JAVA_HOME to a JDK 17+.'); process.exit(1); }
const sdk = findAndroidHome();
if (!sdk) { console.error('Android SDK not found. Install via Android Studio or set ANDROID_HOME.'); process.exit(1); }
console.log(`JAVA_HOME=${java.home} (Java ${java.version})`);
console.log(`ANDROID_HOME=${sdk}`);

const sync = spawnSync(process.execPath, [join(appRoot, 'scripts', 'android-sync.mjs')], { cwd: appRoot, stdio: 'inherit' });
if (sync.status !== 0) process.exit(sync.status ?? 1);

// Point Gradle at the SDK without committing the path (local.properties is gitignored).
writeFileSync(join(appRoot, 'android', 'local.properties'), `sdk.dir=${sdk.replace(/\\/g, '\\\\')}\n`);

// Gradle wrapper download + dependency fetch need the JVM to reach
// services.gradle.org / dl.google.com / Maven Central. Behind a proxy
// (HTTP_PROXY/HTTPS_PROXY), pass it via GRADLE_OPTS system properties.
const gradleEnv = { ...process.env, JAVA_HOME: java.home, ANDROID_HOME: sdk };
const proxyUrl = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
if (proxyUrl) {
  try {
    const u = new URL(proxyUrl);
    const props = `-Dhttps.proxyHost=${u.hostname} -Dhttps.proxyPort=${u.port} -Dhttp.proxyHost=${u.hostname} -Dhttp.proxyPort=${u.port}`;
    gradleEnv.GRADLE_OPTS = `${process.env.GRADLE_OPTS || ''} ${props}`.trim();
    console.log(`GRADLE_OPTS proxy: ${u.hostname}:${u.port}`);
  } catch { /* not a URL — ignore */ }
}
// Spawn .bat through a shell on Windows (Node blocks direct .bat spawns).
const gradleCmd = join(appRoot, 'android', isWin ? 'gradlew.bat' : 'gradlew');
const gradle = spawnSync(isWin ? `"${gradleCmd}" assembleDebug` : gradleCmd, isWin ? [] : ['assembleDebug'], {
  cwd: join(appRoot, 'android'),
  stdio: 'inherit',
  shell: isWin,
  env: gradleEnv,
});
if (gradle.status !== 0) process.exit(gradle.status ?? 1);

const apk = join(appRoot, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
const sha256 = await new Promise((resolve, reject) => {
  const h = createHash('sha256');
  const s = createReadStream(apk);
  s.on('data', (d) => h.update(d));
  s.on('end', () => resolve(h.digest('hex')));
  s.on('error', reject);
});
console.log(`\nDebug APK: ${apk}\nSize: ${(statSync(apk).size / 1024 / 1024).toFixed(2)} MB\nSHA-256: ${sha256}`);
const distApk = join(appRoot, 'dist', 'k-assist-debug.apk');
mkdirSync(dirname(distApk), { recursive: true });
copyFileSync(apk, distApk);
console.log(`Copied to ${distApk}`);
