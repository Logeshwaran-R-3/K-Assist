// Ops console (T-014 shell). No Admin login any more (T-AWS-03 revision):
// unauthenticated local demo shell — queue logic is imported from the tested
// ../src/queues.mjs when served over HTTP; an identical inline fallback
// covers file:// previews. Shop verification is automatic, so the
// verifications queue only surfaces automatically flagged submissions.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const cfg = window.KASSIST_CONFIG || {};
const live = Boolean(cfg.apiBaseUrl);

let createQueueBoard, QUEUES;
try {
  ({ createQueueBoard, QUEUES } = await import('/src/queues.mjs'));
} catch {
  QUEUES = ['verifications', 'catalogue-proposals', 'review-reports', 'discrepancy-escalations'];
  createQueueBoard = (items) => {
    const byId = new Map(items.map((i) => [i.id, i]));
    return {
      list: (q) => { if (!QUEUES.includes(q)) throw new Error('Unknown queue: ' + q); return items.filter((i) => i.queue === q); },
      detail: (id) => byId.get(id) ?? null,
      act: (principal, id, action) => {
        const item = byId.get(id); if (!item) return { ok: false, status: 404, code: 'NOT_FOUND' };
        if (!action || typeof action.type !== 'string') return { ok: false, status: 400, code: 'VALIDATION' };
        item.status = action.nextStatus ?? item.status;
        item.history = [...(item.history ?? []), { action: action.type, by: principal?.userId ?? 'demo-operator', at: new Date().toISOString(), reason: action.reason ?? null }];
        return { ok: true, item };
      },
    };
  };
}

// No login: actions in this demo shell are recorded as the demo operator.
const OPERATOR = { userId: 'demo-operator', role: 'Ops' };
const LS = 'kassist-admin-v1';
const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();

function seedItems() {
  return [
    { id: 'v1', queue: 'verifications', title: 'Meenakshi Stores — Grocery retailer', status: 'Verified', createdAt: ago(3),
      facts: [['Result', 'Verified — GST number found'], ['Type', 'Retailer · Grocery'], ['Phone', 'Verified']] },
    { id: 'v2', queue: 'verifications', title: 'Sri Lakshmi Traders — Grocery supplier', status: 'Verified', createdAt: ago(7),
      facts: [['Result', 'Verified — shop photo + name + location'], ['Type', 'Supplier · Grocery'], ['Phone', 'Verified']] },
    { id: 'v3', queue: 'verifications', title: 'Kumar Agencies — Pharmacy', status: 'Requires Review', createdAt: ago(26),
      facts: [['Result', 'Flagged — pharmacy needs legal check'], ['Type', 'Retailer · Pharmacy'], ['GST number', '33FGHIJ5678K1Z2']] },
    { id: 'v4', queue: 'verifications', title: 'Hotel Ponni Mess — Others (catering)', status: 'Requires Review', createdAt: ago(50),
      facts: [['Result', 'Flagged — GST number not found'], ['GST number', 'Given, but not in register'], ['Next step', 'Shop fixes details and resubmits']] },
    { id: 'c1', queue: 'catalogue-proposals', title: 'New item: Millet Mix 500 g (by Meenakshi Stores)', status: 'Pending', createdAt: ago(9),
      facts: [['By', 'Meenakshi Stores'], ['Proof', 'Shelf photo attached']] },
    { id: 'c2', queue: 'catalogue-proposals', title: 'Name clash: “Thu. Parupu”', status: 'Requires Review', createdAt: ago(31),
      facts: [['Issue', 'Same short name used for Toor Dal and Moong Dal'], ['Safe names', 'Thuvaram Paruppu · Thuvaram · Toor Dal → Toor Dal']] },
    { id: 'c3', queue: 'catalogue-proposals', title: 'Photo check: Aashirvaad Atta 1 kg', status: 'Pending', createdAt: ago(12),
      facts: [['By', 'Supplier'], ['State', 'Not yet approved — hidden until approved']] },
    { id: 'r1', queue: 'review-reports', title: 'Reported review on ORD-1044 (★1, “soap damaged”)', status: 'Flagged', createdAt: ago(5),
      facts: [['Reason', '“Unfair — we offered replacement” (supplier)'], ['Linked', 'DSC-7 still open']] },
    { id: 'r2', queue: 'review-reports', title: 'Reported review on ORD-1042 (★5)', status: 'Flagged', createdAt: ago(40),
      facts: [['Reason', 'Looks copied — needs a human check'], ['Order', 'Received and confirmed']] },
    { id: 'd1', queue: 'discrepancy-escalations', title: 'DSC-7 · Damaged ×4 soap on ORD-1044', status: 'Escalated', createdAt: ago(6),
      facts: [['State', 'Buyer reported → supplier offered 2 replacement → buyer wants full credit'], ['Amount', '4 × ₹18.00 = ₹72.00']] },
    { id: 'd2', queue: 'discrepancy-escalations', title: '3 problems in 7 days (Sri Lakshmi Traders)', status: 'Open', createdAt: ago(20),
      facts: [['Basis', '3 linked problem records'], ['Check', 'See DSC-7 remedy, then close with a note']] },
  ];
}
const ACTIONS = {
  verifications: [
    { type: 'verify', label: 'Verify business', nextStatus: 'Verified', cls: '' },
    { type: 'requires-review', label: 'Requires Review', nextStatus: 'Requires Review', needsReason: true, cls: 'warn' },
    { type: 'reject', label: 'Reject with reason', nextStatus: 'Rejected', needsReason: true, cls: 'danger' },
  ],
  'catalogue-proposals': [
    { type: 'approve', label: 'Approve', nextStatus: 'Approved', cls: '' },
    { type: 'requires-review', label: 'Requires Review', nextStatus: 'Requires Review', needsReason: true, cls: 'warn' },
    { type: 'reject', label: 'Reject with reason', nextStatus: 'Rejected', needsReason: true, cls: 'danger' },
  ],
  'review-reports': [
    { type: 'keep-published', label: 'Keep published', nextStatus: 'Published', cls: 'ghost' },
    { type: 'hide', label: 'Hide review', nextStatus: 'Hidden', needsReason: true, cls: 'warn' },
    { type: 'remove', label: 'Remove review', nextStatus: 'Removed', needsReason: true, cls: 'danger' },
  ],
  'discrepancy-escalations': [
    { type: 'record-remedy', label: 'Record remedy', nextStatus: 'Resolved', needsReason: true, cls: '' },
    { type: 'escalate', label: 'Escalate', nextStatus: 'Escalated', needsReason: true, cls: 'warn' },
  ],
};

let items, users, board, principal = OPERATOR, activeQueue = 'verifications', selectedId = null;
function loadState() {
  try { const raw = JSON.parse(localStorage.getItem(LS)); if (raw && raw.items) { items = raw.items; users = raw.users; return; } } catch { /* seed */ }
  items = seedItems();
  users = [
    { id: 'u1', name: 'Meenakshi Stores', kind: 'Retailer · Grocery', status: 'Verified · Active' },
    { id: 'u2', name: 'Sri Lakshmi Traders', kind: 'Supplier · Grocery', status: 'Verified · Active' },
    { id: 'u3', name: 'Kumar Agencies', kind: 'Retailer · Pharmacy', status: 'Pending' },
    { id: 'u4', name: 'Anbu Provision Store', kind: 'Retailer · Grocery', status: 'Verified · Suspended' },
  ];
}
function save() { try { localStorage.setItem(LS, JSON.stringify({ items, users })); } catch { /* private mode */ } }
const statusChip = (s) => {
  const cls = /Verified|Approved|Published|Resolved/.test(s) ? 'ok' : /Rejected|Removed|Suspended/.test(s) ? 'out' : /Requires Review|Flagged|Escalated/.test(s) ? 'warnline' : 'blue';
  return `<span class="chip ${cls}">${esc(s)}</span>`;
};
function banner(id, cls, html) { const el = document.getElementById(id); if (!el) return; el.className = 'banner ' + cls; el.innerHTML = html; el.hidden = false; }

function renderTabs() {
  document.getElementById('queue-tabs').innerHTML = QUEUES.map((q) => {
    const n = board.list(q).filter((i) => !['Verified', 'Approved', 'Published', 'Resolved', 'Rejected', 'Removed', 'Hidden'].includes(i.status)).length;
    const label = { verifications: 'Shops', 'catalogue-proposals': 'New items', 'review-reports': 'Reviews', 'discrepancy-escalations': 'Problems' }[q];
    return `<button type="button" role="tab" data-queue="${q}" aria-selected="${q === activeQueue}">${label}${n ? `<span class="count">${n} open</span>` : ''}</button>`;
  }).join('');
}
function renderTable() {
  const list = board.list(activeQueue);
  document.getElementById('queue-table').innerHTML = `<thead><tr><th>Item</th><th>Status</th><th>Date</th></tr></thead><tbody>${
    list.map((i) => `<tr class="clickable ${i.id === selectedId ? 'selected' : ''}" data-item="${i.id}" tabindex="0"><td><strong>${esc(i.title)}</strong></td><td>${statusChip(i.status)}</td><td>${when(i.createdAt)}</td></tr>`).join('')
    || '<tr><td colspan="3"><div class="empty"><div class="big">All clear</div>Nothing here.</div></td></tr>'}</tbody>`;
}
function renderDetail() {
  const box = document.getElementById('queue-detail');
  const item = selectedId ? board.detail(selectedId) : null;
  if (!item) { box.innerHTML = `<h2>Details</h2><div class="empty"><div class="big">Select an item</div>Details appear here.</div>`; return; }
  const actions = ACTIONS[item.queue] || [];
  const done = ['Verified', 'Approved', 'Published', 'Resolved', 'Rejected', 'Removed', 'Hidden'].includes(item.status);
  box.innerHTML = `
  <div class="row between wrap"><h2 style="margin:0">${esc(item.title)}</h2>${statusChip(item.status)}</div>
  <dl class="kv" style="margin-top:10px">${(item.facts || []).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
  <h3 style="margin-top:14px">History</h3>
  ${item.history && item.history.length ? `<ul class="timeline">${item.history.map((h) => `<li><strong>${esc(h.action)}</strong> <span class="tiny">by ${esc(h.by)} · ${when(h.at)}${h.reason ? ' · “' + esc(h.reason) + '”' : ''}</span></li>`).join('')}</ul>` : '<p class="small">No actions yet.</p>'}
  ${done ? '<div class="banner ok">Done.</div>' : `
  <hr class="divider"><h3>Take action</h3>
  <form id="act-form">
    <div class="field"><label for="act-reason">Reason</label>
    <textarea id="act-reason" name="reason" placeholder="Short reason"></textarea></div>
    <div class="row wrap">${actions.map((a) => `<button class="btn ${a.cls || ''}" type="submit" data-act="${a.type}" data-next="${a.nextStatus}" data-needs="${a.needsReason ? '1' : ''}">${a.label}</button>`).join('')}</div>
  </form>`}`;
}
function renderUsers() {
  document.getElementById('users-table').innerHTML = `<thead><tr><th>Shop</th><th>Status</th><th></th></tr></thead><tbody>${
    users.map((u) => `<tr><td><strong>${esc(u.name)}</strong><br><span class="tiny">${esc(u.kind)}</span>${u.suspendReason ? `<br><span class="tiny">Reason: ${esc(u.suspendReason)}</span>` : ''}</td><td>${statusChip(u.status)}</td>
    <td>${/Suspended/.test(u.status) ? `<button class="btn small ghost" type="button" data-user-reactivate="${u.id}">Reactivate</button>` : `<button class="btn small danger" type="button" data-user-suspend="${u.id}">Suspend…</button>`}</td></tr>`).join('')}</tbody>`;
}
function renderConfig() {
  document.getElementById('config-body').innerHTML = `
  <dl class="kv">
    <dt>Categories</dt><dd>Grocery · Pharmacy · Others</dd>
    <dt>Bid time</dt><dd>6–48 hours (default 24 h)</dd>
    <dt>Cancel reasons</dt><dd>Out of stock · Delivery issue · Price changed · Duplicate · Other</dd>
    <dt>Server</dt><dd class="mono">${esc(cfg.apiBaseUrl || 'Demo — not connected')}</dd>
    <dt>Region</dt><dd>${esc(cfg.region || 'ap-south-1')}</dd>
  </dl>
  <p class="tiny" style="margin-top:10px">Demo — settings can’t be changed yet.</p>`;
}
function renderAll() {
  renderTabs(); renderTable(); renderDetail(); renderUsers(); renderConfig();
  document.getElementById('admin-chip').innerHTML = `<span class="chip ok">Demo</span>`;
}

document.getElementById('queue-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-queue]'); if (!b) return;
  activeQueue = b.dataset.queue; selectedId = board.list(activeQueue)[0]?.id || null; renderAll();
});
document.getElementById('queue-table').addEventListener('click', (e) => {
  const tr = e.target.closest('[data-item]'); if (!tr) return;
  selectedId = tr.dataset.item; renderAll();
});
document.getElementById('queue-detail').addEventListener('submit', (e) => {
  e.preventDefault();
  const btn = e.submitter; if (!btn || !selectedId) return;
  const reason = document.getElementById('act-reason').value.trim();
  if (btn.dataset.needs && !reason) { banner('console-banner', 'err', '<strong>Reason needed.</strong>'); return; }
  const res = board.act(principal, selectedId, { type: btn.dataset.act, nextStatus: btn.dataset.next, reason: reason || null });
  if (!res.ok) { banner('console-banner', 'err', `<strong>${esc(res.code || 'Error')} (${res.status || ''}).</strong> Not done.`); return; }
  save(); renderAll();
  banner('console-banner', 'ok', `<strong>${esc(res.item.title)}</strong> — now ${esc(res.item.status)}.`);
});
document.getElementById('users-table').addEventListener('click', (e) => {
  const s = e.target.closest('[data-user-suspend]'); const r = e.target.closest('[data-user-reactivate]');
  const box = document.getElementById('suspend-box');
  if (s) {
    const u = users.find((x) => x.id === s.dataset.userSuspend);
    box.innerHTML = `<form id="suspend-form" style="margin-top:10px"><input type="hidden" name="userId" value="${u.id}">
      <div class="banner warn">Suspend <strong>${esc(u.name)}</strong>?</div>
      <div class="field"><label for="sus-reason">Reason</label><input id="sus-reason" name="reason" required placeholder="Short reason"></div>
      <button class="btn danger" type="submit">Suspend account</button></form>`;
    document.getElementById('sus-reason').focus();
  }
  if (r) { const u = users.find((x) => x.id === r.dataset.userReactivate); u.status = u.status.replace('Suspended', 'Active'); u.suspendReason = null; save(); renderAll(); banner('console-banner', 'ok', `<strong>${esc(u.name)}</strong> reactivated.`); }
});
document.addEventListener('submit', (e) => {
  if (!e.target.matches('#suspend-form')) return;
  e.preventDefault();
  const u = users.find((x) => x.id === e.target.userId.value);
  u.status = u.status.replace(/Active|Pending/, (m) => m === 'Pending' ? 'Pending · Suspended' : 'Suspended');
  if (!/Suspended/.test(u.status)) u.status += ' · Suspended';
  u.suspendReason = e.target.reason.value.trim(); save(); renderAll();
  banner('console-banner', 'ok', `<strong>${esc(u.name)}</strong> suspended.`);
});

loadState();
board = createQueueBoard(items);
selectedId = board.list(activeQueue)[0]?.id || null;
document.getElementById('conn-pill').textContent = live ? 'Live' : 'Demo';
document.getElementById('conn-pill').classList.toggle('live', live);
renderAll();
