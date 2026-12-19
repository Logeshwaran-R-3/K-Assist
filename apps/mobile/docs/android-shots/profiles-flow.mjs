import { writeFileSync } from 'node:fs';
const outDir = 'D:/Projects/K-Assist/apps/mobile/docs/android-shots/';
const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const ws = new WebSocket(list[0].webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((resolve) => { const mid = ++id; pending.set(mid, resolve); ws.send(JSON.stringify({ id: mid, method, params })); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send('Runtime.enable'); await send('Page.enable');
const ev = async (raw) => { const r = await send('Runtime.evaluate', { expression: raw, returnByValue: true }); return r.result?.result?.value ?? ('ERR:' + JSON.stringify(r.result).slice(0, 160)); };
const click = (sel) => ev("(() => { const e = document.querySelector('" + sel + "'); if (e) { e.click(); return 'clicked'; } return 'none'; })()");
const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); const data = r.result?.result?.data || r.result?.data; if (data) writeFileSync(outDir + name, Buffer.from(data, 'base64')); };
const profText = () => ev("(() => 'P>>' + (document.querySelector('#view-profile')?.innerText || 'none').slice(0, 450))");
const setRole = async (role) => { await click('#role-seg [data-role="' + role + '"]'); await sleep(1500); await click('#profile-btn'); await sleep(1600); };

await sleep(2000);
// Retailer (default after role clicks below; ensure Retailer first)
await setRole('Retailer');
console.log('RETAILER:', await profText());
await shot('prof-retailer.png');
// Supplier
await setRole('Supplier');
console.log('SUPPLIER:', await profText());
await shot('prof-supplier.png');
console.log('avatar initial:', await ev("(() => 'init=' + document.querySelector('#profile-initials')?.innerText)"));
console.log('edit open:', await click('[data-action="profile-edit-open"]'));
await sleep(1200);
console.log('supplier edit fields:', await ev("(() => 'form=' + !!document.querySelector('#popup-root [data-form=\"supplier-profile-edit\"]') + ' radius=' + !!document.querySelector('#popup-root [name=\"radiusKm\"]'))"));
await shot('prof-supplier-edit.png');
await ev("(() => { const f=document.querySelector('#popup-root [data-form=\"supplier-profile-edit\"]'); if(f){ f.requestSubmit(); return 'submitted'; } return 'none'; })()");
await sleep(1800);
console.log('edit closed:', await ev("(() => 'sheet=' + !!document.querySelector('#popup-root .sheet'))"));
// Staff
await setRole('Staff');
console.log('STAFF:', await profText());
await shot('prof-staff.png');
console.log('staff edit btn:', await ev("(() => 'editBtn=' + !!document.querySelector('#view-profile [data-action=\"profile-edit-open\"]'))"));
console.log('avatar initial staff:', await ev("(() => 'init=' + document.querySelector('#profile-initials')?.innerText)"));
// Back to Retailer
await setRole('Retailer');
console.log('DONE');
ws.close();
process.exit(0);
