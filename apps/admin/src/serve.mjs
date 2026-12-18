// Tiny static server for the admin shell (local dev only; Amplify hosts it after T-AWS-07).
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const port = Number(process.env.PORT ?? 4173);
createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
}).listen(port, () => console.log(`admin shell on http://localhost:${port}`));
