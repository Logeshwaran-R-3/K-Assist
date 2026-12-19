// Static server for the ops console (local dev; Amplify hosts public/ after
// T-AWS-07). Serves public/ plus the tested queue logic at /src/queues.mjs so
// the browser imports the exact createQueueBoard() the tests cover. There is
// no Admin login/pool any more — unauthenticated local demo shell only.
// /config.js is generated from env for the AWS lane (T-AWS-03/06):
//   KASSIST_API_BASE_URL, KASSIST_AWS_REGION,
//   KASSIST_COGNITO_BUSINESS_POOL_ID, KASSIST_COGNITO_CLIENT_ID
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = join(fileURLToPath(new URL('../public', import.meta.url)));
const srcDir = fileURLToPath(new URL('../src', import.meta.url));
const port = Number(process.env.PORT ?? 4173);
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const hasAwsEnv = Boolean(process.env.KASSIST_API_BASE_URL || process.env.KASSIST_COGNITO_BUSINESS_POOL_ID);

function generatedConfig() {
  return `window.KASSIST_CONFIG = ${JSON.stringify({
    apiBaseUrl: process.env.KASSIST_API_BASE_URL ?? '',
    region: process.env.KASSIST_AWS_REGION ?? 'ap-south-1',
    cognito: {
      businessPoolId: process.env.KASSIST_COGNITO_BUSINESS_POOL_ID ?? '',
      businessClientId: process.env.KASSIST_COGNITO_CLIENT_ID ?? '',
    },
  }, null, 2)};\n`;
}

createServer(async (req, res) => {
  try {
    const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (urlPath === '/config.js' && hasAwsEnv) { res.writeHead(200, { 'content-type': MIME['.js'] }); res.end(generatedConfig()); return; }
    if (urlPath === '/src/queues.mjs') {
      res.writeHead(200, { 'content-type': MIME['.js'] });
      res.end(await readFile(join(srcDir, 'queues.mjs'))); return;
    }
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const file = normalize(join(publicDir, rel));
    if (!file.startsWith(publicDir)) { res.writeHead(403).end('Forbidden'); return; }
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Not found');
  }
}).listen(port, () => console.log(`admin console on http://localhost:${port}${hasAwsEnv ? ' (AWS env config active)' : ' (demo mode — set KASSIST_API_BASE_URL for live)'}`));
