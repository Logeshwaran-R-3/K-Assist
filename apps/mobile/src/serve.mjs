// Static server for the retailer app preview (local dev only; the OD-01
// native shell ships the same screens, and any static host can serve public/).
// /config.js is generated from env so the AWS lane (T-AWS-03/06) connects by
// setting variables — no UI code changes:
//   KASSIST_API_BASE_URL, KASSIST_AWS_REGION,
//   KASSIST_COGNITO_BUSINESS_POOL_ID, KASSIST_COGNITO_CLIENT_ID
// (No Admin pool: Admin login was removed — Business pool only.)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('../public', import.meta.url)));
const port = Number(process.env.PORT ?? 4174);
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

function generatedConfig() {
  const cfg = {
    apiBaseUrl: process.env.KASSIST_API_BASE_URL ?? '',
    region: process.env.KASSIST_AWS_REGION ?? 'ap-south-1',
    cognito: {
      businessPoolId: process.env.KASSIST_COGNITO_BUSINESS_POOL_ID ?? '',
      businessClientId: process.env.KASSIST_COGNITO_CLIENT_ID ?? '',
    },
  };
  return `window.KASSIST_CONFIG = ${JSON.stringify(cfg, null, 2)};\n`;
}
// True when any AWS env is set; otherwise serve the committed demo config.js as-is.
const hasAwsEnv = Boolean(process.env.KASSIST_API_BASE_URL || process.env.KASSIST_COGNITO_BUSINESS_POOL_ID || process.env.KASSIST_COGNITO_CLIENT_ID);

createServer(async (req, res) => {
  try {
    const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (urlPath === '/config.js' && hasAwsEnv) {
      res.writeHead(200, { 'content-type': MIME['.js'] }); res.end(generatedConfig()); return;
    }
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const file = normalize(join(root, rel));
    if (!file.startsWith(root)) { res.writeHead(403).end('Forbidden'); return; }
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Not found');
  }
}).listen(port, () => console.log(`k-assist retailer app on http://localhost:${port}${hasAwsEnv ? ' (AWS env config active)' : ' (demo mode — set KASSIST_API_BASE_URL for live)'}`));
