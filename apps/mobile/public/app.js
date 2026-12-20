// K-Assist retailer/supplier/staff app. Demo adapter applies commits to local
// state with the same contract as services/api (T-012): auth/shop-scope is
// role state here, Idempotency-Key replay returns the original ref once,
// every commit appends audit + notification. Live mode (apiBaseUrl set)
// POSTs the same paths/bodies to API Gateway (T-AWS-06) — see api.js.
// SRS trace (kept in code, not shown to users): FR-ONB-001 FR-ONB-003
// FR-ONB-004 FR-ONB-005 FR-CAT-003 FR-CAT-007 FR-VOI-001 FR-VOI-004
// FR-VOI-007 FR-VOI-008 FR-INV-002 FR-INV-003 FR-INV-005 FR-INV-006
// FR-INV-008 FR-INV-009 FR-LOW-001 FR-LOW-002 FR-LOW-004 FR-LOW-005
// FR-DIS-003 FR-DIS-004 FR-BID-002 FR-BID-003 FR-BID-005 FR-BID-008
// FR-ORD-006 FR-ORD-007 FR-DEL-003 FR-DEL-005 FR-DEL-007 FR-DEL-008
// FR-PAY-002 FR-PAY-004 FR-PAY-005 FR-PAY-008 FR-LOC-003 FR-LOC-004
// FR-LOC-005 FR-SHR-001 FR-SHR-002 FR-XCU-003. UI copy is deliberately
// short for non-technical shop users; backend-pending features say so in
// one line (demo/typed voice, demo OCR extract, push needs backend).
(function () {
  'use strict';
  const LS_KEY = 'kassist-demo-v2';
  const API = window.KASSIST_API;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rs = (paise) => '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const when = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const ago = (iso) => {
    const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
    if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60); if (h < 48) return h + ' h ago';
    return Math.round(h / 24) + ' d ago';
  };
  const flagOf = (v) => (v.qty <= 0 ? 'out' : v.qty <= v.threshold ? 'low' : 'ok');
  const variant = (id) => S.variants.find((v) => v.id === id);
  const vname = (v) => (S.lang === 'ta' && v && v.nameTa) ? v.nameTa : (v ? v.name : '');
  const byName = (id) => { const v = variant(id); if (v) return vname(v); const s = (window.KASSIST_TA_BY_ID || {})[id]; return s ? (S.lang === 'ta' ? s.nameTa : s.name) : id; };
  const reqTitle = (r) => { const v = r.variantId && variant(r.variantId); if (v) return `${vname(v)} ×${r.qty}`; if (S.lang === 'ta') { const core = String(r.title || '').replace(/\s*×\d+$/, ''); const ta = (window.KASSIST_TA_NAMES || {})[core] || (window.KASSIST_TA_NAMES || {})[core.replace(/^AppDrive /, '')]; if (ta) return `${ta} ×${r.qty}`; } return r.title; };
  const t = (k) => (window.KASSIST_STRINGS[S.lang] && window.KASSIST_STRINGS[S.lang][k]) || window.KASSIST_STRINGS.en[k] || k;
  const outstanding = (o) => o.committed - o.receivedCum - o.cancelledCum;
  const currentPayable = (o) => o.basisPaise + o.adjustments.reduce((a, x) => a + x.deltaPaise, 0);
  const ackTotal = (o) => o.payments.filter((p) => p.status === 'Acknowledged').length && o.payments.filter((p) => p.status === 'Acknowledged').reduce((a, p) => a + p.amountPaise, 0);
  const recordedUnack = (o) => o.payments.filter((p) => p.status === 'Recorded').reduce((a, p) => a + p.amountPaise, 0);
  const myParty = () => (S.role === 'Supplier' ? 'Sri Lakshmi Traders' : 'Meenakshi Stores');

  let S;
  // P1-D1 (state loss): a force-stop mid-save can truncate the stored JSON;
  // fall back to the previous good snapshot (.bak) before reseeding.
  try {
    const raw = localStorage.getItem(LS_KEY);
    try { S = raw ? JSON.parse(raw) : null; } catch { S = null; }
    if (!S) { const bak = localStorage.getItem(LS_KEY + '.bak'); if (bak) S = JSON.parse(bak); }
    S = S || window.KASSIST_SEED();
  } catch { S = window.KASSIST_SEED(); }
  S.ui = S.ui || { view: 'home', selectedVariant: null, selectedOrder: null, selectedRequest: null, invFilter: 'all', invQuery: '', sortBids: 'price', staffQuery: 'shampoo', onbStep: 1, onbDraft: {}, otpAttempts: 0 };
  S.deliveryPersons = S.deliveryPersons || [
    { name: 'Ramesh K.', mobile: '+91 98430 77665', vehicleNo: 'TN 59 AB 4821' },
    { name: 'Murugan S.', mobile: '+91 97510 33448', vehicleNo: 'TN 58 C 9130' },
  ];
  function save() {
    try {
      const prev = localStorage.getItem(LS_KEY);
      if (prev) localStorage.setItem(LS_KEY + '.bak', prev);
      localStorage.setItem(LS_KEY, JSON.stringify(S));
    } catch { /* private mode */ }
  }
  let seq = 100;
  const uid = (p) => p + '-' + (++seq) + '-' + Date.now().toString(36);

  function notify(title, body, kind) {
    S.notifications.unshift({ id: uid('n'), title, body, at: new Date().toISOString(), eventAt: new Date().toISOString(), read: false, kind: kind || 'info' });
  }
  function audit(action, entity) { S.audit.push({ action, entity, at: new Date().toISOString(), by: myParty() }); }
  function addMovement(variantId, delta, type, source, reason) {
    const v = variant(variantId); v.qty += delta;
    const m = { id: uid('m'), variantId, delta, type, source, actor: myParty() + (S.role === 'Staff' ? ' · staff' : ''), at: new Date().toISOString(), balance: v.qty, reason: reason || null };
    S.movements.unshift(m); return m;
  }
  function err(code, message) { const e = new Error(message); e.code = code; e.status = 400; return e; }

  // ---- commit engine: the ONLY write path (mirrors SDD §11 single writer) ----
  function applyCommit(type, p) {
    switch (type) {
      case 'sale.confirm': {
        const refs = p.items.map((it) => {
          const neg = variant(it.variantId).qty - it.qty < 0;
          const m = addMovement(it.variantId, -it.qty, 'Sale', p.source || 'VoiceSale', neg ? 'Recorded with negative stock (override)' : null);
          if (neg) notify(t('m_negative_stock_recorded'), `${byName(it.variantId)} went below zero. It is flagged for reconciliation.`, 'out');
          return m.id;
        });
        const v0 = variant(p.items[0].variantId);
        if (v0 && flagOf(v0) !== 'ok') notify(`${t('low_title')}: ${vname(v0)}`, `${t('x_now')} ${v0.qty} ${t('x_left')} (${t('alert_at')} ${v0.threshold}).`, 'low');
        return { refs };
      }
      case 'inventory.add': {
        const m = addMovement(p.variantId, p.qty, p.kind, p.kind === 'Opening' ? 'ManualInit' : 'ManualPurchase', p.note || null);
        return { ref: m.id };
      }
      case 'inventory.reverse': {
        const orig = S.movements.find((m) => m.id === p.movementId);
        if (!orig) throw err('NOT_FOUND', `No movement ${p.movementId}.`);
        if (S.movements.some((x) => x.reverses === orig.id)) throw err('INVALID_TRANSITION', t('e_this_movement_is_already_reversed'));
        const m = addMovement(orig.variantId, -orig.delta, 'Reversal', 'Correction', p.reason);
        m.reverses = orig.id; orig.reversedBy = m.id; return { ref: m.id };
      }
      case 'inventory.redo': {
        // Redo of an Undo: compensating movement against the head reversal.
        const rev = S.movements.find((m) => m.id === p.movementId);
        if (!rev || rev.type !== 'Reversal') throw err('VALIDATION', t('e_redo_needs_a_reversal_movement'));
        if (S.movements.some((x) => x.reverses === rev.id)) throw err('INVALID_TRANSITION', t('e_this_reversal_was_already_redone'));
        const m = addMovement(rev.variantId, -rev.delta, 'Reversal', 'Correction', p.reason || 'Redo of undone transaction');
        m.reverses = rev.id; rev.reversedBy = m.id; return { ref: m.id };
      }
      case 'inventory.reconcile': {
        const v = variant(p.variantId); const delta = p.counted - v.qty;
        if (!delta) return { ref: 'no-change' };
        const m = addMovement(p.variantId, delta, t('adjustment'), 'Reconciliation', `Physical count ${p.counted} vs system ${v.qty - delta}`);
        return { ref: m.id };
      }
      case 'variant.update': {
        const v = variant(p.variantId);
        if (p.pricePaise != null) v.pricePaise = p.pricePaise;
        if (p.threshold != null) v.threshold = p.threshold;
        if (p.shelf != null) v.shelf = p.shelf;
        return { ref: v.id };
      }
      case 'proposal.submit': {
        // New item saves straight to stock (no approval queue).
        const nameTa = (p.nameTa || '').trim();
        const v = { id: uid('v-new'), name: p.name, nameTa, brand: '—', pack: p.pack || '—', pricePaise: p.pricePaise ?? null, threshold: p.threshold ?? 0, qty: 0, shelf: p.shelf || '—', aliases: [p.alias, nameTa].filter(Boolean), provisional: false, sold7: 0, sold30: 0 };
        S.variants.push(v);
        if (p.qty > 0) addMovement(v.id, p.qty, 'Opening', 'ManualInit', t('new_item'));
        return { ref: v.id };
      }
      case 'request.publish': {
        const items = (p.items && p.items.length ? p.items : [{ variantId: p.variantId, qty: p.qty }]).filter((it) => it.variantId && it.qty > 0);
        if (!items.length) throw err('VALIDATION', t('e_add_at_least_one_item_with_quantity'));
        for (const it of items) {
          const v = variant(it.variantId);
          if (!v || v.provisional) throw err('PROVISIONAL_BLOCKED', t('e_your_own_listing_cannot_be_bid_on_until_it_is_mapped_to_a_catalogue_product'));
        }
        const first = items[0]; const v0 = variant(first.variantId);
        const closesAtIso = p.closesAt || new Date(Date.now() + (p.windowHours || 24) * 3600e3).toISOString();
        const title = items.length === 1 ? `${v0.name} ×${first.qty}` : `${v0.name} ×${first.qty} +${items.length - 1} more`;
        const r = { id: 'REQ-' + (234 + S.requests.length), title, variantId: first.variantId, qty: first.qty, items, urgency: p.urgency, status: 'Open', round: 1, bidDeadline: closesAtIso, acceptDeadline: new Date(Date.parse(closesAtIso) + 24 * 3600e3).toISOString(), area: 'Madurai · 12 km', mine: true, bids: [] };
        S.requests.unshift(r); notify(t('m_request_published'), `${r.title} is open for bids to eligible suppliers near Madurai.`, 'info');
        return { ref: r.id };
      }
      case 'request.followup': {
        const r0 = S.requests.find((x) => x.id === p.requestId); const b = r0 && r0.bids.find((x) => x.id === p.bidId);
        if (!r0 || !b) throw err('VALIDATION', t('e_bid_not_found_for_follow_up'));
        const rem = r0.qty - b.avail;
        if (rem <= 0) throw err('VALIDATION', t('e_this_bid_already_covers_the_full_quantity'));
        const closesAtIso = p.closesAt || new Date(Date.now() + 24 * 3600e3).toISOString();
        const r = { id: 'REQ-' + (234 + S.requests.length), title: `${variant(r0.variantId).name} ×${rem}`, variantId: r0.variantId, qty: rem, items: [{ variantId: r0.variantId, qty: rem }], urgency: r0.urgency, status: 'Open', round: 1, bidDeadline: closesAtIso, acceptDeadline: new Date(Date.parse(closesAtIso) + 24 * 3600e3).toISOString(), area: r0.area, mine: true, bids: [] };
        S.requests.unshift(r); notify(t('m_request_published'), `${r.title} is open for bids to eligible suppliers near Madurai.`, 'info');
        return { ref: r.id };
      }
      case 'bid.select': {
        const r = S.requests.find((x) => x.id === p.requestId); const b = r.bids.find((x) => x.id === p.bidId);
        const committed = p.mode === 'accept-available' ? b.avail : r.qty;
        const o = { id: 'ORD-' + (1045 + S.orders.length), supplier: b.supplier, retailer: 'Meenakshi Stores', status: 'Pending Supplier Acceptance', variantId: r.variantId, committed, unitPaise: b.unitPaise, dispatchedCum: 0, receivedCum: 0, cancelledCum: 0, extraFlag: false, basisPaise: committed * b.unitPaise, adjustments: [], createdAt: new Date().toISOString(), acceptBy: r.acceptDeadline, deliveryRef: '', deliveryAddress: S.shop.address || '', payments: [], discrepancies: [], timeline: [{ to: 'Pending Supplier Acceptance', actor: 'System', at: new Date().toISOString(), note: `Bid v${b.version} frozen — ${rs(b.unitPaise)}/unit${p.mode === 'accept-available' ? ` · shortfall ${r.qty - b.avail} not ordered from this supplier` : ''}` }] };
        S.orders.unshift(o); r.status = 'Ordered';
        notify(t('m_order_created') + o.id, `${b.supplier} · ${committed} units. Waiting for supplier.`, 'info');
        return { ref: o.id };
      }
      case 'request.rerun': { const r = S.requests.find((x) => x.id === p.requestId); r.round += 1; r.status = 'Open'; r.bids = []; r.bidDeadline = new Date(Date.now() + 24 * 3600e3).toISOString(); return { ref: r.id }; }
      case 'request.close': { const r = S.requests.find((x) => x.id === p.requestId); if (r.status === 'Open') r.status = r.bids.length ? 'Closed' : 'NoBids'; return { ref: r.id }; }
      case 'request.cancel': { const r = S.requests.find((x) => x.id === p.requestId); r.status = 'Cancelled'; return { ref: r.id }; }
      case 'supplier.bid': {
        const r = S.requests.find((x) => x.id === p.requestId);
        let b = r.bids.find((x) => x.supplier === 'Sri Lakshmi Traders');
        if (b) { b.avail = p.avail; b.unitPaise = p.unitPaise; b.delivery = p.delivery; b.version += 1; }
        else { b = { id: uid('b'), supplier: 'Sri Lakshmi Traders', rating: 4.6, ratingCount: 128, fulfilled: '96% received in full', avail: p.avail, unitPaise: p.unitPaise, delivery: p.delivery, version: 1, distanceKm: supplierDirectoryFor('Sri Lakshmi Traders').distanceKm }; r.bids.push(b); }
        return { ref: b.id, version: b.version };
      }
      case 'supplier.bid.withdraw': { const r = S.requests.find((x) => x.id === p.requestId); r.bids = r.bids.filter((b) => b.id !== p.bidId); return { ref: p.requestId }; }
      case 'order.transition': {
        const o = S.orders.find((x) => x.id === p.orderId);
        if (p.action === 'supplier-cancel' && !p.reason) throw err('VALIDATION', t('e_a_cancellation_reason_is_required'));
        if (p.action === 'accept') { o.status = 'Accepted'; o.timeline.push({ to: 'Accepted', actor: o.supplier, at: new Date().toISOString(), note: 'Precise delivery location now shared for this order' }); }
        if (p.action === 'reject') { o.status = 'Rejected by Supplier'; o.timeline.push({ to: 'Rejected by Supplier', actor: o.supplier, at: new Date().toISOString(), note: p.reason || '' }); }
        if (p.action === 'supplier-cancel') { const rem = outstanding(o); o.cancelledCum += rem; o.status = o.receivedCum > 0 ? 'Partially Received' : 'Cancelled by Supplier'; o.timeline.push({ to: o.status, actor: o.supplier, at: new Date().toISOString(), note: 'Reason: ' + p.reason + ` · remaining ${rem} cancelled` }); }
        if (p.action === 'retailer-cancel') { const rem = outstanding(o); o.cancelledCum += rem; o.status = o.receivedCum > 0 ? 'Closed (remainder cancelled)' : 'Cancelled by Retailer'; o.timeline.push({ to: o.status, actor: o.retailer, at: new Date().toISOString(), note: 'Reason: ' + (p.reason || '—') + ` · only the unreceived remainder (${rem}) is cancelled; receipts stand` }); }
        if (p.action === 'remainder-adjust') { o.cancelledCum += p.qty; if (!outstanding(o)) o.status = 'Closed'; o.adjustments.push({ deltaPaise: -p.qty * o.unitPaise, reason: p.reason || 'Remainder adjusted', at: new Date().toISOString() }); o.timeline.push({ to: o.status, actor: myParty(), at: new Date().toISOString(), note: `Remainder ${p.qty} adjusted · payable ${rs(-p.qty * o.unitPaise)}` }); }
        return { ref: o.id };
      }
      case 'order.dispatch': {
        const o = S.orders.find((x) => x.id === p.orderId);
        if (p.deliveryPerson) o.deliveryPerson = p.deliveryPerson;
        if (p.vehicleNo) o.vehicleNo = p.vehicleNo;
        if (p.contact) o.contact = p.contact;
        o.dispatchedCum += p.qty; o.status = o.receivedCum > 0 ? 'Partially Received' : 'Dispatched';
        o.deliveryRef = 'DISP-' + (92 + S.orders.length) + ` · ${o.dispatchedCum} dispatched`;
        o.timeline.push({ to: 'Dispatched', actor: o.supplier, at: new Date().toISOString(), note: `Sent ${p.qty}${p.delay ? ' · ' + p.delay : ''}` });
        notify(t('m_dispatched') + o.id, `${p.qty} units sent.`, 'info');
        return { ref: o.id };
      }
      case 'receipt.confirm': {
        const o = S.orders.find((x) => x.id === p.orderId);
        o.receivedCum += p.qty; if (p.extra) o.extraFlag = true;
        const m = addMovement(o.variantId, p.qty, 'VerifiedReceipt', 'DeliveryReceipt', `Receipt on ${o.id}${p.extra ? ' · extra qty flagged' : ''}`);
        o.status = outstanding(o) === 0 ? 'Received in Full' : 'Partially Received';
        o.timeline.push({ to: o.status, actor: o.retailer, at: new Date().toISOString(), note: `Receipt confirmed: ${p.qty} verified · stock +${p.qty} (movement ${m.id})` });
        notify(t('m_receipt_confirmed') + o.id, `${p.qty} ${t('x_units_added')} ${outstanding(o)} ${t('x_still_outstanding')}`, 'ok');
        return { ref: m.id, movementId: m.id };
      }
      case 'discrepancy.report': { const o = S.orders.find((x) => x.id === p.orderId); o.discrepancies.unshift({ id: uid('DSC'), type: p.dtype, qty: p.qty, status: 'Open', expected: p.expected, received: p.received, comment: p.comment, at: new Date().toISOString(), photos: p.photos || 0, thread: [{ by: myParty(), at: new Date().toISOString(), text: `Reported: ${p.dtype} — ${p.comment}` }] }); return { ref: o.id }; }
      case 'discrepancy.respond': { const o = S.orders.find((x) => x.id === p.orderId); const d = o.discrepancies.find((x) => x.id === p.discId); d.thread.push({ by: myParty(), at: new Date().toISOString(), text: p.text }); d.status = p.resolve ? 'Resolved' : 'Responded'; if (p.resolve) d.thread.push({ by: 'System', at: new Date().toISOString(), text: 'Remedy recorded. Replacement stock needs a new receipt confirmation.' }); return { ref: d.id }; }
      case 'payment.record': { const o = S.orders.find((x) => x.id === p.orderId); const pay = { id: uid('pay'), amountPaise: p.amountPaise, mode: p.mode, status: 'Recorded', recordedBy: myParty(), at: new Date().toISOString(), ref: p.ref || '' }; o.payments.push(pay); notify(t('m_payment_recorded') + o.id, `${rs(p.amountPaise)} ${p.mode} recorded. It counts toward settlement only after acknowledgement.`, 'pay'); return { ref: pay.id }; }
      case 'payment.act': { const o = S.orders.find((x) => x.id === p.orderId); const pay = o.payments.find((x) => x.id === p.paymentId); pay.status = p.action === 'ack' ? 'Acknowledged' : 'Disputed'; if (p.reason) pay.disputeReason = p.reason; return { ref: pay.id }; }
      case 'review.submit': { const o = S.orders.find((x) => x.id === p.orderId); o.review = p; notify(`New review: ${o.id}`, `${myParty()} rated ★${p.overall}${p.comment ? ` — ${p.comment}` : ''}`, 'ok'); return { ref: o.id }; }
      case 'ocr.confirm': {
        const refs = p.lines.map((l) => addMovement(l.variantId, l.qty, p.purpose === 'OpeningInit' ? 'Opening' : 'Purchase', 'OcrPurchase', 'Register photo review').id);
        return { refs };
      }
      case 'membership.invite': { if (!S.memberships.some((m) => m.mobile === p.mobile)) S.memberships.push({ name: p.name || 'New staff', mobile: p.mobile, perms: p.perms || 'Shelf search only', status: 'Invited' }); return { ref: p.mobile }; }
      case 'deliveryPerson.add': { if (!S.deliveryPersons.some((d) => d.mobile === p.mobile)) S.deliveryPersons.push({ name: p.name, mobile: p.mobile, vehicleNo: p.vehicleNo }); return { ref: p.mobile }; }
      case 'supplier.update': { Object.assign(S.supplier, p); S.supplier.updatedAt = new Date().toISOString(); return { ref: 'supplier' }; }
      default: throw err('UNKNOWN_COMMIT', t('e_unknown_commit') + type);
    }
  }

  // Live commit adapter (Session B): maps demo commit types onto Session A's
  // published routes (services/api/src/index.mjs). Demo mode never reaches
  // here. Types with no dedicated route yet (remainder-adjust,
  // deliveryPerson.add) fall back to the skeleton /commits/demo contract —
  // see the missing-endpoint list in UI_TRACEABILITY.md §6.
  // Identity reset: the persisted role/profile bag must never leak across
  // accounts on a shared device. Called on every sign-in and on logout;
  // server /me (when live) then re-establishes the real role + shop.
  function resetIdentityState() {
    closePopup(); // stale sheets from the previous account must not survive sign-out/sign-in
    S.ui.popup = null; S.ui.selectedOrder = null; S.ui.selectedRequest = null;
    const seed = window.KASSIST_SEED();
    S.role = seed.role; S.roleFromServer = false;
    S.shop = seed.shop; S.supplier = seed.supplier;
    S.memberships = seed.memberships; S.staffPerms = seed.staffPerms;
    S.meMobile = ''; S.ui.view = 'home'; delete S.shopId;
  }
  async function ensureShopId() {
    if (S.shopId) return S.shopId;
    if (!API.live) return null;
    try {
      const me = await API.get('/me');
      // Server role is the truth in live mode (never the demo picker or a
      // stale persisted S.role from a previous account on this device).
      if (me && ['Retailer', 'Supplier', 'Staff'].includes(me.role)) { S.role = me.role; S.roleFromServer = true; }
      S.shopId = (me.shopIds && me.shopIds[0]) || null;
      if (S.shopId || S.roleFromServer) save();
    } catch (_e) { /* endpoints that allow it default to the principal's shop */ }
    return S.shopId || null;
  }
  function shopPoint() { const s = S.shop || {}; return Number.isFinite(s.lat) && Number.isFinite(s.lng) ? { lat: s.lat, lng: s.lng } : null; }
  function supplierPoint() { const s = S.supplier || {}; return Number.isFinite(s.lat) && Number.isFinite(s.lng) ? { lat: s.lat, lng: s.lng } : shopPoint(); }
  const moveBody = (variantId, delta, type, reason) => (shopIdRef ? { shopId: shopIdRef, variantId, delta, type: type || 'Purchase', reason: reason || null } : { variantId, delta, type: type || 'Purchase', reason: reason || null });
  let shopIdRef = null;
  async function liveCommit(type, p, key) {
    shopIdRef = await ensureShopId();
    const post = (path, body, k) => API.post(path, body, k || key);
    switch (type) {
      case 'sale.confirm': {
        const refs = [];
        for (let i = 0; i < p.items.length; i++) {
          const m = await post('/inventory/movements', moveBody(await resolveLiveVariantId(p.items[i].variantId), -p.items[i].qty, 'Sale', t('voice_sale')), `${key}-${i}`);
          mirrorLiveMovement(m);
            refs.push(m.id || `${key}-${i}`);
        }
        return { refs };
      }
      case 'ocr.confirm': {
        const refs = [];
        for (let i = 0; i < p.lines.length; i++) {
          const m = await post('/inventory/movements', moveBody(await resolveLiveVariantId(p.lines[i].variantId), p.lines[i].qty, p.purpose === 'OpeningInit' ? 'Opening' : 'Purchase', 'Register photo review'), `${key}-${i}`);
          mirrorLiveMovement(m);
          refs.push(m.id || `${key}-${i}`);
        }
        return { refs };
      }
      case 'inventory.add': { const r = await post('/inventory/movements', moveBody(await resolveLiveVariantId(p.variantId), p.qty, p.kind, p.note)); mirrorLiveMovement(r); return r; }
      case 'inventory.reverse': { const r = await post('/inventory/reverse', { movementId: p.movementId, reason: p.reason }); mirrorLiveMovement(r); return r; }
      case 'inventory.redo': {
        const rev = S.movements.find((m) => m.id === p.movementId);
        if (!rev) throw err('VALIDATION', t('e_redo_needs_the_original_reversal_in_local_history'));
        const r = await post('/inventory/movements', moveBody(await resolveLiveVariantId(rev.variantId), -rev.delta, t('adjustment'), p.reason || 'Redo of undone transaction'));
        mirrorLiveMovement(r);
        return r;
      }
      case 'inventory.reconcile': return post('/inventory/reconciliation', { shopId: shopIdRef || undefined, lines: [{ variantId: await resolveLiveVariantId(p.variantId), countedQty: p.counted }] });
      case 'variant.update': {
        const vid = await resolveLiveVariantId(p.variantId);
        const out = await post('/shop-variants', { shopId: shopIdRef || undefined, variantId: vid, pricePaise: p.pricePaise, threshold: p.threshold });
        if (p.shelf) {
          const parts = String(p.shelf).split('·').map((s) => s.trim()).filter(Boolean);
          await post('/shelf-locations', { shopId: shopIdRef || undefined, variantId: vid, rack: parts[0] || undefined, shelf: parts[1] || parts[0] || undefined, location: p.shelf }, `${key}-shelf`);
        }
        return out;
      }
      case 'proposal.submit': {
        // API requires packSize/packUnit; the New-item form collects only a
        // free-text name, so parse a trailing "<n> <unit>" ("Sugar 1 kg")
        // and default to 1 unit. Name sent without the pack suffix.
        let packSize = p.packSize; let packUnit = p.packUnit; let pname = p.name;
        if (packSize == null || packUnit == null) {
          const m = String(p.name || '').match(/^(.*?)\s*(\d+(?:\.\d+)?)\s*(kg|g|mg|l|ml|pc|pcs|units?)?\.?$/i);
          if (m && m[1].trim()) { pname = m[1].trim(); packSize = Number(m[2]); packUnit = (m[3] || 'unit').toLowerCase(); }
          else { packSize = packSize ?? 1; packUnit = packUnit ?? 'unit'; }
        }
        const v = await post('/catalogue/proposals', { shopId: shopIdRef || undefined, name: pname, packSize, packUnit, brand: p.brand, nameTa: p.nameTa || undefined });
        if (p.qty > 0 && v.id) mirrorLiveMovement(await post('/inventory/movements', moveBody(v.id, p.qty, 'Opening', t('new_item')), `${key}-open`));
        if (v.id && (p.pricePaise != null || p.threshold)) {
          try { await post('/shop-variants', { shopId: shopIdRef || undefined, variantId: v.id, pricePaise: p.pricePaise ?? undefined, threshold: p.threshold ?? undefined }, `${key}-price`); } catch (_e) { /* best-effort price/threshold */ }
        }
        // Mirror the server variant locally (real UUID, provisional per
        // FR-CAT-007) so Stock/Buy pickers never offer seed-only ids live.
        if (v.id) {
          S.variants.push({ id: v.id, name: p.name, nameTa: p.nameTa || '', brand: p.brand || '—', pack: `${packSize} ${packUnit}`, pricePaise: p.pricePaise ?? null, threshold: p.threshold ?? 0, qty: p.qty || 0, shelf: p.shelf || '—', aliases: p.nameTa ? [p.nameTa] : [], provisional: v.provisional !== false, sold7: 0, sold30: 0 });
          save();
        }
        return { ref: v.id, ...v };
      }
      case 'request.publish': {
        const rawItems = (p.items && p.items.length ? p.items : [{ variantId: p.variantId, qty: p.qty }]);
        const items = [];
        for (const it of rawItems) items.push({ ...it, variantId: await resolveLiveVariantId(it.variantId) });
        // Dev fallback: shops onboarded without captured GPS have no coords;
        // the seed/demo world is Madurai. Production path is onboarding
        // geolocate (onb-geolocate -> shop lat/lng -> shopPoint()).
        const req = await post('/requests', { items, closesAt: p.closesAt, deliveryPoint: shopPoint() || { lat: 9.9252, lng: 78.1198 }, title: p.title });
        const pub = await post('/requests/publish', { requestId: req.id }, `${key}-pub`);
        const first = items[0] || {};
        S.requests.unshift({
          id: pub.id || req.id,
          title: p.title || req.title || `${(variant(first.variantId) || {}).name || first.variantId} ×${first.qty || ''}`,
          variantId: first.variantId, qty: first.qty || 0, items,
          urgency: p.urgency || 'Normal', status: 'Open', round: req.round ?? 1,
          bidDeadline: req.closesAt || p.closesAt,
          acceptDeadline: req.acceptByAt || new Date(Date.now() + 24 * 3600e3).toISOString(),
          area: 'Madurai · 12 km', mine: true, bids: [],
        });
        save();
        return { ref: pub.id || req.id };
      }
      case 'request.followup': { const r = await post('/requests/follow-up', { requestId: p.requestId, bidId: p.bidId, closesAt: p.closesAt }); return { ref: r.id }; }
      case 'bid.select': {
        const req = S.requests.find((x) => x.id === p.requestId);
        const bid = req && req.bids.find((x) => x.id === p.bidId);
        const order = await post('/requests/select', { requestId: p.requestId, bidId: p.bidId, mode: p.mode, consentToSplit: p.mode === 'accept-available' ? true : undefined });
        const line = (order.items && order.items[0]) || {};
        const committed = line.committedQty ?? (bid ? bid.avail : 0);
        const unitPaise = line.unitPaise ?? (bid ? bid.unitPaise : 0);
        S.orders.unshift({
          id: order.id, supplier: bid ? bid.supplier : 'Supplier', retailer: S.shop.name || 'Retailer',
          retailerShopId: order.retailerShopId, supplierShopId: order.supplierShopId,
          status: 'Pending Supplier Acceptance', variantId: line.variantId || (req && req.variantId),
          committed, unitPaise, dispatchedCum: 0, receivedCum: 0, cancelledCum: 0, extraFlag: false,
          basisPaise: committed * unitPaise, adjustments: [],
          createdAt: order.createdAt || new Date().toISOString(),
          acceptBy: (req && req.acceptDeadline) || new Date().toISOString(), deliveryRef: '',
          deliveryAddress: S.shop.address || '', payments: [], discrepancies: [],
          timeline: [{ to: 'Pending Supplier Acceptance', actor: 'System', at: new Date().toISOString(), note: `Bid frozen — ${rs(unitPaise)}/unit` }],
        });
        if (req) req.status = 'Ordered';
        save();
        return { ref: order.id, ...order };
      }
      case 'request.rerun': return post('/requests/rebid', { requestId: p.requestId, closesAt: new Date(Date.now() + 24 * 3600e3).toISOString() });
      case 'request.close': {
        const r = await post('/requests/close', { requestId: p.requestId });
        const local = S.requests.find((x) => x.id === p.requestId);
        if (local) { local.status = 'Closed'; save(); }
        return r;
      }
      case 'request.cancel': return post('/requests/cancel', { requestId: p.requestId });
      case 'supplier.bid': {
        const req = S.requests.find((x) => x.id === p.requestId);
        const items = (p.items && p.items.length ? p.items : [{ variantId: req ? req.variantId : undefined, availQty: p.avail, unitPaise: p.unitPaise }]);
        const existing = req && req.bids.find((b) => b.supplier === myParty());
        const bid = await post(existing ? '/bids/edit' : '/bids', { requestId: p.requestId, items, deliveryEstimateAt: p.delivery });
        if (req && bid) {
          const entry = { id: bid.id, supplier: myParty(), rating: null, ratingCount: 0, fulfilled: 'New supplier', avail: items[0].availQty, unitPaise: items[0].unitPaise, delivery: bid.deliveryEstimateAt || p.delivery, version: bid.version ?? 1, distanceKm: 4.2 };
          const i = req.bids.findIndex((b) => b.id === entry.id || b.supplier === entry.supplier);
          if (i >= 0) req.bids[i] = entry; else req.bids.push(entry);
          save();
        }
        return bid;
      }
      case 'supplier.bid.withdraw': return post('/bids/withdraw', { bidId: p.bidId });
      case 'order.transition': {
        if (p.action === 'accept' || p.action === 'reject') {
          const r = await post('/orders/respond', { orderId: p.orderId, action: p.action, reason: p.reason || undefined });
          const o = S.orders.find((x) => x.id === p.orderId);
          if (o) {
            o.status = p.action === 'accept' ? 'Accepted' : 'Rejected by Supplier';
            o.timeline.push({ to: o.status, actor: o.supplier, at: new Date().toISOString(), note: p.action === 'accept' ? 'Precise delivery location now shared for this order' : (p.reason || '') });
            save();
          }
          return r;
        }
        if (p.action === 'supplier-cancel' || p.action === 'retailer-cancel') {
          const r = await post('/orders/cancel', { orderId: p.orderId, reason: p.reason || undefined });
          const o = S.orders.find((x) => x.id === p.orderId);
          if (o) {
            o.cancelledCum += outstanding(o);
            o.status = o.receivedCum > 0 ? 'Partially Received' : (p.action === 'supplier-cancel' ? 'Cancelled by Supplier' : 'Cancelled by Retailer');
            o.timeline.push({ to: o.status, actor: myParty(), at: new Date().toISOString(), note: `Reason: ${p.reason || '—'}` });
            save();
          }
          return r;
        }
        return post('/commits/demo', { type, ...p }); // remainder-adjust: no dedicated route yet
      }
      case 'order.dispatch': {
        const o = S.orders.find((x) => x.id === p.orderId);
        const r = await post('/orders/dispatch', { orderId: p.orderId, loads: [{ variantId: o ? o.variantId : undefined, qty: p.qty }], delayNote: p.delay || undefined, personnelRef: p.deliveryPerson || undefined });
        if (o) {
          o.dispatchedCum += p.qty;
          o.status = o.receivedCum > 0 ? 'Partially Received' : 'Dispatched';
          o.deliveryRef = `Dispatched · ${o.dispatchedCum} dispatched`;
          if (p.deliveryPerson) o.deliveryPerson = p.deliveryPerson;
          o.timeline.push({ to: 'Dispatched', actor: o.supplier, at: new Date().toISOString(), note: `Sent ${p.qty}${p.delay ? ' · ' + p.delay : ''}` });
          save();
        }
        return r;
      }
      case 'receipt.confirm': {
        const o = S.orders.find((x) => x.id === p.orderId);
        const r = await post('/orders/receipt', { orderId: p.orderId, lines: [{ variantId: o ? o.variantId : undefined, receivedQty: p.qty, extra: p.extra || undefined }] });
        if (o) {
          o.receivedCum += p.qty;
          if (p.extra) o.extraFlag = true;
          o.status = outstanding(o) <= 0 ? 'Received in Full' : 'Partially Received';
          o.timeline.push({ to: o.status, actor: o.retailer, at: new Date().toISOString(), note: `Receipt confirmed: ${p.qty} verified` });
          save();
        }
        return r;
      }
      case 'discrepancy.report': {
        const o = S.orders.find((x) => x.id === p.orderId);
        return post('/discrepancies', { orderId: p.orderId, variantId: o ? o.variantId : undefined, type: p.dtype, expectedQty: p.expected, actualQty: p.received, comment: p.comment, photoRefs: [] });
      }
      case 'discrepancy.respond': return p.resolve
        ? post('/discrepancies/resolve', { discrepancyId: p.discId })
        : post('/discrepancies/respond', { discrepancyId: p.discId, response: p.text });
      case 'payment.record': {
        // Batch 5 P0 fix: backend requires fromShopId/toShopId = the two
        // order parties (payments.mjs recordPayment); omitting them 400'd
        // every UI recording. Parties are stored on the local order at
        // bid.select time (or fall back to the caller's own shop).
        const o = S.orders.find((x) => x.id === p.orderId);
        const pay = await post('/payments', {
          orderId: p.orderId,
          fromShopId: (o && o.retailerShopId) || shopIdRef || undefined,
          toShopId: (o && o.supplierShopId) || undefined,
          amountPaise: p.amountPaise, method: p.mode, note: p.ref || undefined,
        });
        if (o && pay) {
          o.payments.push({ id: pay.id, amountPaise: pay.amountPaise ?? p.amountPaise, mode: pay.method ?? p.mode, status: pay.status || 'Recorded', recordedBy: myParty(), at: pay.recordedAt || new Date().toISOString(), ref: p.ref || '' });
          save();
        }
        return pay;
      }
      case 'payment.act': {
        const res = await post(p.action === 'ack' ? '/payments/acknowledge' : '/payments/dispute', { paymentId: p.paymentId, reason: p.reason || undefined });
        const o = S.orders.find((x) => (x.payments || []).some((pay) => pay.id === p.paymentId));
        const pay = o && o.payments.find((x) => x.id === p.paymentId);
        if (pay) {
          pay.status = (res && res.status) || (p.action === 'ack' ? 'Acknowledged' : 'Disputed');
          if (p.action === 'dispute') pay.disputeReason = p.reason;
          save();
        }
        return res;
      }
      case 'review.submit': return post('/reviews', { orderId: p.orderId, ratings: p.ratings, comment: p.comment });
      case 'membership.invite': return post('/staff/invite', { shopId: shopIdRef || undefined, mobile: p.mobile, name: p.name, perms: p.perms });
      case 'supplier.update': {
        let areaResult = null;
        const pt = supplierPoint() || { lat: 9.9252, lng: 78.1198 }; // dev fallback, see request.publish
        if (pt && p.radiusKm) {
          try { areaResult = await post('/supplier/service-area', { shopId: shopIdRef || undefined, lat: pt.lat, lng: pt.lng, radiusKm: p.radiusKm, label: p.areaText || undefined }); } catch (_e) { areaResult = null; }
        }
        const avail = Array.isArray(p.availability) ? p.availability : [];
        for (let i = 0; i < avail.length; i++) {
          try { await post('/supplier/availability', { variantId: avail[i] }, `${key}-av${i}`); } catch (_e) { /* best-effort per line */ }
        }
        return { ref: 'supplier', area: areaResult };
      }
      default: return post('/commits/demo', { type, ...p });
    }
  }
  // Live reads (fire-and-forget; local demo state stays authoritative on error).
  let lowStockLiveAt = 0;
  async function refreshLowStockLive() {
    if (!API.live || Date.now() - lowStockLiveAt < 30000) return;
    lowStockLiveAt = Date.now();
    const shopId = await ensureShopId();
    if (!shopId) return;
    try {
      const data = await API.get(`/inventory/low-stock?shopId=${encodeURIComponent(shopId)}`);
      let changed = false;
      for (const row of data.rows || []) {
        const v = variant(row.variantId);
        if (!v) continue;
        if (Number.isFinite(row.qty) && row.qty !== v.qty) { v.qty = row.qty; changed = true; }
        if (Number.isFinite(row.threshold) && row.threshold !== v.threshold) { v.threshold = row.threshold; changed = true; }
      }
      if (changed) { save(); renderAll(); }
    } catch (_e) { /* keep local stock view */ }
  }
  // Live catalogue read (Batch 3): replace seed variants with the shop's
  // server variants (real UUIDs) so Stock/Buy pickers post ids the API knows.
  let variantsLiveAt = 0;
  async function refreshVariantsLive(force = false) {
    if (!API.live || (!force && Date.now() - variantsLiveAt < 30000)) return;
    variantsLiveAt = Date.now();
    const shopId = await ensureShopId();
    if (!shopId) return;
    try {
      const data = await API.get(`/shops/${encodeURIComponent(shopId)}/variants`);
      const rows = data.variants || [];
      if (!rows.length) return;
      const oldById = {}; for (const v0 of S.variants) oldById[v0.id] = v0;
      const mapped = rows.map((r) => {
        const nameTa = r.nameTa || (window.KASSIST_TA_NAMES || {})[r.name] || (window.KASSIST_TA_NAMES || {})[String(r.name || '').replace(/^AppDrive /, '')] || (oldById[r.variantId] && oldById[r.variantId].nameTa) || '';
        return {
          id: r.variantId, name: r.name, nameTa, brand: r.brand || '—', pack: r.pack || '—',
          pricePaise: r.pricePaise ?? null, threshold: r.threshold ?? 0, qty: r.qty ?? 0,
          shelf: '—', aliases: nameTa ? [nameTa] : [], provisional: !!r.provisional, sold7: 0, sold30: 0,
        };
      });
      const ids = new Set(mapped.map((v) => v.id));
      if (S.ui.reqLines) for (const ln of S.ui.reqLines) if (!ids.has(ln.variantId)) ln.variantId = (mapped.find((v) => !v.provisional) || mapped[0] || {}).id || ln.variantId;
      const fingerprint = (list) => list.map((v) => `${v.id}:${v.qty}:${v.nameTa || ''}:${v.name}:${v.pack}:${v.pricePaise ?? ''}:${v.threshold}:${v.provisional ? 1 : 0}`).join(',');
      if (fingerprint(mapped) !== fingerprint(S.variants)) {
        S.variants = mapped; save(); renderAll();
      }
    } catch (_e) { /* keep local catalogue view */ }
  }
  const UUID_SHAPE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  // Live mutations must post server catalogue UUIDs. Seed/demo variant ids
  // are slugs (v-oil); posting one makes Aurora reject the insert
  // (variant_id is uuid -> 42804). Bridge: force-refresh the catalogue and
  // map the seed variant to its server row by name; never guess.
  async function resolveLiveVariantId(variantId) {
    if (!variantId || UUID_SHAPE_RE.test(variantId)) return variantId;
    const seed = variant(variantId);
    await refreshVariantsLive(true);
    const norm = (s) => String(s || '').trim().toLowerCase();
    const seedFull = seed ? norm(`${seed.name} ${seed.pack || ''}`) : '';
    const hits = seed ? S.variants.filter((v) => UUID_SHAPE_RE.test(v.id)
      && (norm(v.name) === norm(seed.name) || norm(v.name) === seedFull || norm(`${v.name} ${v.pack || ''}`) === seedFull)) : [];
    if (hits.length === 1) return hits[0].id;
    throw err('VALIDATION', seed ? `Item "${seed.name}" is not in the server catalogue yet — open Stock once so it loads, then retry.` : 'Item catalogue still loading — open Stock once, then retry.');
  }
  // Live movement mirror: server-confirmed movements land in Recent with
  // their real ids (so Undo/Redo hit the backend) and the variant qty
  // follows the server balance. Demo mode uses addMovement instead.
  function mirrorLiveMovement(res) {
    if (!res || !res.id || !res.variantId) return;
    const m = {
      id: res.id, variantId: res.variantId, delta: Number(res.delta) || 0,
      type: res.type || 'Purchase', source: res.source || 'Manual', actor: res.actor || '',
      at: res.at || new Date().toISOString(), balance: res.balance ?? null,
      reason: res.reason || null, reverses: res.reverses || undefined, reversedBy: undefined,
    };
    const ix = S.movements.findIndex((x) => x.id === m.id);
    if (ix >= 0) S.movements[ix] = m; else S.movements.unshift(m);
    const v = variant(m.variantId);
    if (v && m.balance != null) v.qty = m.balance;
    save();
  }
  // Recent hydration: shop-wide server movements replace the local list so
  // sales from any device/session appear (and Undo targets real ids).
  let movementsLiveAt = 0;
  async function refreshMovementsLive(force = false) {
    if (!API.live || (!force && Date.now() - movementsLiveAt < 30000)) return;
    movementsLiveAt = Date.now();
    const shopId = await ensureShopId();
    if (!shopId) return;
    try {
      const data = await API.get(`/inventory/latest?shopId=${encodeURIComponent(shopId)}&limit=30`);
      const rows = data.movements || [];
      if (!rows.length) return;
      S.movements = rows.map((m) => ({
        id: m.id, variantId: m.variantId, delta: Number(m.delta) || 0, type: m.type,
        source: m.source || '', actor: m.actor || '', at: m.at || new Date().toISOString(),
        balance: m.balance ?? 0, reason: m.reason || null,
        reverses: m.reverses || undefined, reversedBy: m.reversedBy || undefined,
      }));
      save();
      if (S.ui.view === 'home') renderAll();
    } catch (_e) { /* keep local movements */ }
  }
  // Live supplier inbox (Batch 3): server Open requests merged over local
  // rows, preserving locally appended bids/orders context by id.
  let supplierRequestsLiveAt = 0;
  async function refreshSupplierRequestsLive() {
    // Supplier-only endpoint: never call it from a Retailer/Staff session
    // (mirrors refreshRetailerRequestsLive's role guard).
    if (!API.live || S.role !== 'Supplier' || Date.now() - supplierRequestsLiveAt < 30000) return;
    supplierRequestsLiveAt = Date.now();
    try {
      const data = await API.get('/supplier/requests');
      const rows = data.requests || [];
      const byId = new Map(S.requests.map((r) => [r.id, r]));
      const mapped = rows.map((r) => {
        const local = byId.get(r.id);
        const first = (r.items && r.items[0]) || {};
        return {
          id: r.id,
          title: r.title || `${(variant(first.variantId) || {}).name || first.variantId} ×${first.qty || ''}`,
          variantId: first.variantId, qty: first.qty || 0, items: r.items || [],
          urgency: r.urgency || 'Normal', status: 'Open', round: r.round ?? 1,
          bidDeadline: r.closesAt, acceptDeadline: r.acceptByAt || r.closesAt,
          area: 'Madurai · 12 km', mine: local ? local.mine : false, bids: local ? local.bids : [],
        };
      });
      const serverIds = new Set(mapped.map((r) => r.id));
      S.requests = [...mapped, ...S.requests.filter((r) => !serverIds.has(r.id))];
      save();
      if (S.role === 'Supplier') renderAll();
    } catch (_e) { /* keep local request list */ }
  }
  // P1-D2: retailer bid visibility across sessions — fetch server bid cards
  // when a request is opened and merge them over local bids (local party
  // names/ratings win; server ids/qty/prices are authoritative).
  const bidCardsLiveAt = new Map();
  async function refreshBidCardsLive(requestId) {
    if (!API.live || !requestId) return;
    if (Date.now() - (bidCardsLiveAt.get(requestId) || 0) < 30000) return;
    bidCardsLiveAt.set(requestId, Date.now());
    try {
      const data = await API.get(`/bid-cards?requestId=${encodeURIComponent(requestId)}`);
      const req = S.requests.find((r) => r.id === requestId);
      if (!req) return;
      const byId = new Map((req.bids || []).map((b) => [b.id, b]));
      req.bids = (data.cards || []).map((c) => {
        const local = byId.get(c.bidId);
        const it = (c.items && c.items[0]) || {};
        return {
          id: c.bidId,
          supplier: (local && local.supplier) || c.supplierName || 'Supplier',
          rating: local ? local.rating : (c.rating?.avgOverall ?? null),
          ratingCount: local ? local.ratingCount : (c.rating?.publishedReviewCount ?? 0),
          fulfilled: local ? local.fulfilled : 'Supplier',
          avail: it.availableQty ?? (local && local.avail) ?? 0,
          unitPaise: it.unitPaise ?? (local && local.unitPaise) ?? 0,
          delivery: c.deliveryEstimateAt || (local && local.delivery) || '',
          version: c.version ?? 1,
          distanceKm: local ? local.distanceKm : '',
        };
      });
      save();
      if (S.ui.selectedRequest === requestId) openPopup(popupHTMLFor('request', requestId), requestId, 'request', requestId);
    } catch (_e) { /* keep local bids */ }
  }
  // P1-D3: server order list (scoped server-side) hydrates Orders screens
  // for both parties; payments ride along for the payment lifecycle UI.
  const ORDER_STATUS_MAP = { PendingSupplierAcceptance: 'Pending Supplier Acceptance', Accepted: 'Accepted', Dispatched: 'Dispatched', PartiallyDispatched: 'Dispatched', PartiallyReceived: 'Partially Received', Fulfilled: 'Received in Full', Cancelled: 'Cancelled by Supplier', RejectedBySupplier: 'Rejected by Supplier' };
  let ordersLiveAt = 0;
  async function refreshOrdersLive() {
    if (!API.live || Date.now() - ordersLiveAt < 30000) return;
    ordersLiveAt = Date.now();
    try {
      const data = await API.get('/orders');
      const rows = data.orders || [];
      if (!rows.length) return;
      S.orders = rows.map((o) => {
        const items = o.items || [];
        const first = items[0] || {};
        const committed = items.reduce((s, i) => s + (i.committedQty || 0), 0);
        const dispatchedCum = items.reduce((s, i) => s + (i.dispatchedQty || 0), 0);
        const receivedCum = items.reduce((s, i) => s + (i.receivedQty || 0), 0);
        const cancelledCum = items.reduce((s, i) => s + (i.cancelledQty || 0), 0);
        const retailerName = o.retailerName || (S.role === 'Retailer' ? S.shop.name : 'Retailer');
        const supplierName = o.supplierName || (S.role === 'Supplier' ? myParty() : 'Supplier');
        let status = ORDER_STATUS_MAP[o.status] || o.status || 'Pending Supplier Acceptance';
        if (committed > 0 && receivedCum >= committed) status = 'Received in Full';
        else if (receivedCum > 0 && status !== 'Cancelled by Supplier') status = 'Partially Received';
        const recorderName = (p) => (p.recorderShopId === o.retailerShopId ? retailerName : p.recorderShopId === o.supplierShopId ? supplierName : (p.recordedBy || ''));
        return {
          id: o.id, supplier: supplierName, retailer: retailerName,
          retailerShopId: o.retailerShopId, supplierShopId: o.supplierShopId,
          status, variantId: first.variantId, committed, unitPaise: first.unitPaise ?? 0,
          dispatchedCum, receivedCum, cancelledCum, extraFlag: items.some((i) => (i.extraQty || 0) > 0),
          basisPaise: o.basisPaise ?? committed * (first.unitPaise ?? 0),
          adjustments: (o.adjustments || []).map((a) => ({ id: a.id, deltaPaise: a.amountPaise ?? a.deltaPaise ?? 0, reason: a.kind || a.reason || '', at: a.createdAt || o.createdAt })),
          createdAt: o.createdAt, acceptBy: o.acceptByAt || o.createdAt,
          deliveryRef: '', deliveryAddress: (o.preciseLocation && (o.preciseLocation.addressText || o.preciseLocation.address)) || S.shop.address || '',
          payments: (o.payments || []).filter((p) => p.kind !== 'Reversal').map((p) => ({ id: p.id, amountPaise: p.amountPaise, mode: p.method, status: p.status, recordedBy: recorderName(p), at: p.recordedAt, ref: p.note || '', disputeReason: p.disputeReason || undefined })),
          discrepancies: [], timeline: [{ to: status, actor: 'System', at: o.createdAt, note: '' }],
        };
      });
      save();
      if (S.ui.view === 'orders') renderAll();
    } catch (_e) { /* keep local orders */ }
  }
  // P1-D3: retailer request list (own requests, server truth across sessions).
  let retailerRequestsLiveAt = 0;
  async function refreshRetailerRequestsLive() {
    if (!API.live || S.role !== 'Retailer' || Date.now() - retailerRequestsLiveAt < 30000) return;
    retailerRequestsLiveAt = Date.now();
    try {
      const data = await API.get('/requests');
      const rows = data.requests || [];
      const byId = new Map(S.requests.map((r) => [r.id, r]));
      const mapped = rows.map((r) => {
        const local = byId.get(r.id);
        const first = (r.items && r.items[0]) || {};
        return {
          id: r.id,
          title: r.title || `${(variant(first.variantId) || {}).name || first.variantId} ×${first.qty || ''}`,
          variantId: first.variantId, qty: first.qty || 0, items: r.items || [],
          urgency: r.urgency || (local && local.urgency) || 'Normal',
          status: r.status === 'Awarded' ? 'Ordered' : (r.status || 'Open'),
          round: r.round ?? 1, bidDeadline: r.closesAt, acceptDeadline: r.acceptByAt || r.closesAt,
          area: 'Madurai · 12 km', mine: true, bids: local ? local.bids : [],
        };
      });
      const serverIds = new Set(mapped.map((r) => r.id));
      S.requests = [...mapped, ...S.requests.filter((r) => !serverIds.has(r.id))];
      save();
      if (S.ui.view === 'procure') renderAll();
    } catch (_e) { /* keep local requests */ }
  }
  let notifPrimed = false;
  let notifToastTimer = null;
  function showNotifToast(title, body) {
    const el = document.getElementById('notif-toast');
    if (!el) return;
    el.textContent = [title, body].filter(Boolean).join(' — ');
    el.hidden = false;
    if (notifToastTimer) clearTimeout(notifToastTimer);
    notifToastTimer = setTimeout(() => { el.hidden = true; }, 8000);
  }
  async function refreshNotificationsLive() {
    if (!API.live) return;
    const shopId = await ensureShopId();
    if (!shopId) return;
    try {
      const data = await API.get(`/notifications?shopId=${encodeURIComponent(shopId)}`);
      const incoming = (data.notifications || []).map((n) => ({ id: n.id, title: n.title || 'Notification', body: n.body || '', kind: n.kind || 'info', read: !!(n.read || n.readAt), eventAt: n.createdAt || n.at || new Date().toISOString(), server: true }));
      const known = new Set(S.notifications.map((n) => n.id));
      const fresh = incoming.filter((n) => !known.has(n.id) && !n.read);
      const localOnly = S.notifications.filter((n) => !incoming.some((m) => m.id === n.id));
      S.notifications = [...incoming, ...localOnly].slice(0, 50);
      save();
      const wasPrimed = notifPrimed;
      notifPrimed = true;
      try { renderChrome(); } catch (_e) { /* badge refreshes on next render */ }
      if (wasPrimed && fresh.length) showNotifToast(fresh[0].title, fresh[0].body);
    } catch (_e) { /* keep local inbox */ }
  }
  async function commit(type, payload, idemKey) {
    const key = idemKey || uid('idem');
    if (!API.live) {
      if (S.idem[key]) return { ...(S.idem[key].result || {}), ref: S.idem[key].ref, replayed: true };
      const result = applyCommit(type, payload);
      const ref = result.ref || (result.refs && result.refs.join(',')) || key;
      S.idem[key] = { ref, result }; audit(type, ref); save();
      return { ...result, ref };
    }
    return liveCommit(type, payload, key);
  }
  window.KASSIST_DEMO = { handle: async (_m, _p, body, key) => commit(body.type, body.payload || body, key) };

  // ---------------- UI helpers ----------------
  const ICONS = {
    home: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/></svg>',
    box: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8"/></svg>',
    mic: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5"/></svg>',
    cart: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 3h2l2.4 12.4A2 2 0 0 0 9.4 17h7.9a2 2 0 0 0 2-1.6L20.5 7H6"/><circle cx="10" cy="21" r="1"/><circle cx="18" cy="21" r="1"/></svg>',
    list: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>',
    search: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>',
    more: '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
    bag: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#1F74BA" stroke-width="2" aria-hidden="true"><path d="M6 7h12l1 14H5L6 7zM9 9V6a3 3 0 0 1 6 0v3"/></svg>',
  };
  const flagChip = (v) => {
    const f = flagOf(v);
    if (f === 'out') return `<span class="chip out">${t('x_out_of_stock')} · 0/${v.threshold}</span>`;
    if (f === 'low') return `<span class="chip low">${t('low_title')} · ${v.qty} ${t('x_left')}, ${t('alert_at')} ${v.threshold}</span>`;
    return `<span class="chip ok">${t('in_stock')} · ${v.qty}</span>`;
  };
  const urgencyChip = (u) => (u === 'Emergency' || u === 'Urgent')
    ? `<span class="chip out">${t('emergency_x')}</span>`
    : `<span class="chip ok">${t('normal')}</span>`;
  const dtLocalValue = (d) => { const p = (n) => String(n).padStart(2, '0'); const t = d instanceof Date ? d : new Date(d); return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}T${p(t.getHours())}:${p(t.getMinutes())}`; };
  // Undo/redo chain: each Undo/Redo appends a compensating Reversal pointing
  // at the previous head. Odd chain length = currently undone, even = active.
  const reversalOf = (m) => S.movements.find((x) => x.reverses === m.id) || null;
  const chainHead = (m) => { let cur = m; let next; while ((next = reversalOf(cur))) cur = next; return cur; };
  const movementUndone = (m) => { let cur = m; let n = 0; let next; while ((next = reversalOf(cur))) { n += 1; cur = next; } return n % 2 === 1; };
  const movementRowHTML = (m) => {
    let action;
    if (m.type === 'Reversal') {
      action = reversalOf(m)
        ? `<span class="tiny">${t('redone')}</span>`
        : `<button class="btn small ghost" type="button" data-action="movement-redo" data-id="${m.id}">${t('redo')}</button>`;
    } else if (movementUndone(m)) {
      action = `<span class="tiny">${t('undone')}</span> <button class="btn small ghost" type="button" data-action="movement-redo" data-id="${chainHead(m).id}">${t('redo')}</button>`;
    } else {
      action = `<button class="btn small ghost" type="button" data-action="movement-undo" data-id="${chainHead(m).id}">${t('undo')}</button>`;
    }
    return `<tr><td>${esc(byName(m.variantId))}</td><td>${esc(m.type)}<br><span class="tiny">${esc(m.source)}</span></td><td class="num mono">${m.delta > 0 ? '+' : ''}${m.delta}</td><td class="num mono">${m.balance}</td><td>${ago(m.at)}</td><td>${action}</td></tr>`;
  };
  const statusChip = (s) => {
    const cls = /Received in Full|Accepted/.test(s) ? 'ok' : /Partially|Dispatched/.test(s) ? 'blue' : /Rejected|Cancelled/.test(s) ? 'out' : /Pending/.test(s) ? 'warnline' : '';
    return `<span class="chip ${cls}">${esc(s)}</span>`;
  };
  // Quantities are always typable number inputs (no +/- steppers anywhere).
  const stepper = (name, val) => `<input name="${name}" type="number" min="0" value="${val}" inputmode="numeric" class="qty-input" aria-label="${name}">`;
  // Rack/Shelf entry is numeric-only; the stored/displayed value gets the
  // "Rack "/"Shelf " prefix automatically (e.g. "Rack 3 · Shelf 2").
  const digitsOnly = (v) => String(v ?? '').replace(/\D/g, '');
  const formatRackShelf = (rack, shelf) => [digitsOnly(rack) ? `Rack ${digitsOnly(rack)}` : '', digitsOnly(shelf) ? `Shelf ${digitsOnly(shelf)}` : ''].filter(Boolean).join(' · ');
  const parseRackShelf = (value) => {
    const rack = String(value ?? '').match(/rack\s*(\d+)/i);
    const shelf = String(value ?? '').match(/shelf\s*(\d+)/i);
    return { rack: rack ? rack[1] : '', shelf: shelf ? shelf[1] : '' };
  };
  const banner = (id, cls, html) => `<div class="banner ${cls}" id="${id}" role="status" hidden>${html}</div>`;
  function showBanner(id, cls, html) { const el = document.getElementById(id); if (!el) return; el.className = 'banner ' + cls; el.innerHTML = html; el.hidden = false; }
  const formVal = (form, name) => (form.elements[name] ? form.elements[name].value.trim() : '');

  // ---------- Popup sheets (product, order, request, stock forms, alerts) ----------
  function sheetHead(title, sub) {
    return `<div class="sheet-head"><div class="row between wrap" style="gap:10px"><div><h2 style="margin:0">${esc(title)}</h2>${sub ? `<div class="small">${esc(sub)}</div>` : ''}</div><button type="button" class="popup-close" data-action="popup-close" aria-label="${t('aria_close')}">✕</button></div></div>`;
  }
  function openPopup(html, label, kind, data) {
    S.ui.popup = { kind: kind || 'custom', data: data || null };
    const root = document.getElementById('popup-root');
    root.innerHTML = `<div class="overlay" data-action="popup-backdrop"><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(label || 'Popup')}">${html}</div></div>`;
  }
  function closePopup() { const root = document.getElementById('popup-root'); if (root) root.innerHTML = ''; if (S.ui) S.ui.popup = null; }
  function popupHTMLFor(kind, data) {
    if (kind === 'variant') { const v = variant(data); return v ? sheetHead(v.name) + variantDetailHTML(v) : ''; }
    if (kind === 'order') { const o = S.orders.find((x) => x.id === data); return o ? sheetHead(o.id + ' · ' + byName(o.variantId)) + orderDetailHTML(o) : ''; }
    if (kind === 'request') { const r = S.requests.find((x) => x.id === data); return r ? sheetHead(r.title) + requestDetailHTML(r) : ''; }
    if (kind === 'notifications') return sheetHead(t('notif_title')) + notificationsHTML();
    if (kind === 'stock-add') return sheetHead(t('add_stock')) + stockAddFormHTML();
    if (kind === 'stock-count') return sheetHead(t('count_stock')) + stockCountFormHTML();
    if (kind === 'stock-new') return sheetHead(t('new_item')) + newItemFormHTML();
    if (kind === 'profile-edit') return sheetHead('Edit profile') + profileEditFormHTML();
    if (kind === 'supplier') return sheetHead(data) + supplierDemoHTML(data);
    return '';
  }
  function profileEditFormHTML() {
    if (S.role === 'Supplier') return `<section class="card" style="margin:0"><form data-form="supplier-profile-edit">
      <div class="field"><label for="sp-name">${t('business_name')}</label><input id="sp-name" name="name" value="${esc(S.supplier.name)}"></div>
      <div class="field"><label for="sp-address">${t('address')}</label><input id="sp-address" name="address" value="${esc(S.shop.address)}"></div>
      <div class="grid two">
        <div class="field"><label for="sp-area">${t('service_area')}</label><input id="sp-area" name="areaText" value="${esc(S.supplier.areaText)}"></div>
        <div class="field"><label for="sp-radius">${t('radius_km')}</label><input id="sp-radius" name="radiusKm" type="number" min="1" value="${S.supplier.radiusKm}" inputmode="numeric"></div>
      </div>
      <button class="btn" type="submit">${t('save_profile')}</button></form></section>`;
    return `<section class="card" style="margin:0"><form data-form="profile-edit">
      <div class="field"><label for="pf-name">${t('shop_name')}</label><input id="pf-name" name="name" value="${esc(S.shop.name)}"></div>
      <div class="field"><label for="pf-address">${t('address')}</label><input id="pf-address" name="address" value="${esc(S.shop.address)}"></div>
      <div class="banner warn" style="margin-bottom:10px">${t('name_address_changes_re_check_verification')}</div>
      <button class="btn" type="submit">${t('save_profile')}</button></form></section>`;
  }
  function supplierDemoHTML(name) {
    const d = supplierDirectoryFor(name);
    const bids = S.requests.flatMap((r) => r.bids).filter((b) => b.supplier === name);
    const b0 = bids[0];
    const rating = b0 ? b0.rating : null; const ratingCount = b0 ? b0.ratingCount : 0;
    const ownReviews = S.orders.filter((o) => o.supplier === name && o.review).map((o) => ({ by: o.retailer, stars: o.review.overall, text: o.review.comment || '' }));
    const reviews = [...ownReviews, ...(d.reviews || [])];
    return `<section class="card" style="margin:0"><div class="row wrap" style="gap:14px;align-items:center">
      <div class="profile-photo-big">${esc(String(name || 'S').charAt(0))}</div>
      <span><strong style="font-size:19px">${esc(name)}</strong><br><span class="small">${esc(d.category)} · ${esc(d.location)}</span></span></div>
      <dl class="kv" style="margin-top:12px">
        <dt>${t('name')}</dt><dd><strong>${esc(name)}</strong></dd>
        <dt>${t('category')}</dt><dd>${esc(d.category)}</dd>
        <dt>${t('contact')}</dt><dd>${esc(d.phone)}</dd>
        <dt>${t('location')}</dt><dd>${esc(d.location)}${d.distanceKm != null ? ' · ' + d.distanceKm + ' ' + t('x_km_away') : ''}</dd>
        <dt>${t('rating')}</dt><dd>${rating ? '★ ' + rating + ' (' + ratingCount + ' reviews)' : t('no_ratings')}</dd>
      </dl>
      <h3 style="margin-top:14px">${t('recent_reviews')}</h3>
      ${reviews.length ? reviews.map((r) => `<div style="padding:8px 0;border-bottom:1px solid var(--line)"><strong>${'★'.repeat(r.stars || 0)}${'☆'.repeat(Math.max(0, 5 - (r.stars || 0)))}</strong> <span class="small">by ${esc(r.by)}</span><br><span class="small">${esc(r.text)}</span></div>`).join('') : `<p class="small">${t('no_reviews_yet')}</p>`}
    </section>`;
  }
  function refreshPopup() {
    const p = S.ui.popup; if (!p) return;
    const root = document.getElementById('popup-root'); if (!root || !root.innerHTML) return;
    const html = popupHTMLFor(p.kind, p.data); if (!html) { closePopup(); return; }
    root.innerHTML = `<div class="overlay" data-action="popup-backdrop"><div class="sheet" role="dialog" aria-modal="true">${html}</div></div>`;
  }
  function shopPhoto() { return S.shop.photoDataUrl || (S.ui.onbDraft && S.ui.onbDraft.photoDataUrl) || ''; }
  function notificationsHTML() {
    const unread = S.notifications.filter((n) => !n.read).length;
    return `<div class="card" style="margin:0"><div class="row between"><strong>${unread ? unread + ' ' + t('x_new') : t('x_all_read')}</strong>
      ${unread ? `<button class="btn small ghost" type="button" data-action="notif-read-all">${t('mark_read')} all</button>` : ''}</div>
      ${S.notifications.map((n) => `<div class="notif ${n.read ? '' : 'unread'}"><div class="row between wrap"><button type="button" class="notif-title-btn" data-action="notif-open" data-id="${n.id}">${esc(S.lang === 'ta' && n.taTitle ? n.taTitle : n.title)}</button>
        ${n.read ? '' : `<button class="linkbtn" type="button" data-action="notif-read" data-id="${n.id}">${t('mark_read')}</button>`}</div>
        <div class="small">${esc(S.lang === 'ta' && n.taBody ? n.taBody : n.body)}</div><div class="tiny">${ago(n.eventAt)}</div></div>`).join('') || `<p class="small">${t('no_notifications')}</p>`}
    </div>`;
  }
  // Tap a notification -> relevant page (order/request/product popup).
  function notifTarget(n) {
    if (n.target) return n.target;
    const text = n.title + ' ' + n.body;
    const ord = text.match(/ORD-\d+/); if (ord) return { view: 'orders', order: ord[0] };
    const req = text.match(/REQ-\d+/i); if (req) return { view: 'procure', req: req[0].toUpperCase() };
    const v = S.variants.find((x) => text.includes(x.name)); if (v) return { view: 'inventory', variant: v.id };
    if (n.kind === 'pay') return { view: 'orders' };
    return { view: 'home' };
  }
  function openTargetPopups(tg) {
    if (tg.order) { const o = S.orders.find((x) => x.id === tg.order); if (o) openPopup(popupHTMLFor('order', o.id), o.id, 'order', o.id); }
    else if (tg.req) { const r = S.requests.find((x) => x.id === tg.req); if (r) openPopup(popupHTMLFor('request', r.id), r.title, 'request', r.id); }
    else if (tg.variant) { const v = variant(tg.variant); if (v) openPopup(popupHTMLFor('variant', v.id), v.name, 'variant', v.id); }
  }
  function supplierDirectoryFor(name) {
    const dir = (S.supplierDirectory || []).find((d) => d.name === name);
    return dir || { name, phone: '—', category: 'Grocery', location: 'Madurai', distanceKm: null, reviews: [] };
  }
  function bidDistanceKm(b) {
    if (b.distanceKm != null) return b.distanceKm;
    const d = supplierDirectoryFor(b.supplier);
    return d.distanceKm;
  }
  // Bid windows that have run out close automatically and notify once.
  function expireRequests() {
    let changed = false;
    for (const r of S.requests) {
      if (r.status === 'Open' && new Date(r.bidDeadline) < new Date()) {
        r.status = r.bids.length ? 'Closed' : 'NoBids';
        notify(t('m_bids_closed') + r.id, r.bids.length ? r.bids.length + ' ' + t('x_bids_received') : t('x_no_bids_received'), 'info');
        changed = true;
      }
    }
    if (changed) save();
  }

  function pendingActions() {
    const a = [];
    // Retailer-centric stock/bid actions never appear on the Supplier home:
    // a supplier's To do is acceptance, payment acknowledgement and other
    // supplier-side work only (below).
    if (S.role !== 'Supplier') {
      S.variants.filter((v) => flagOf(v) === 'out').forEach((v) => a.push({ kind: 'stock', view: 'procure', variant: v.id, title: vname(v), text: `${t('x_out_of_stock')} · 0/${v.threshold}`, cta: t('emergency'), cls: 'danger' }));
      S.variants.filter((v) => flagOf(v) === 'low').forEach((v) => a.push({ kind: 'stock', view: 'procure', variant: v.id, title: vname(v), text: `${t('x_low_word')} · ${v.qty} ${t('x_left')}`, cta: t('replenish'), cls: 'warn' }));
      S.requests.filter((r) => r.status === 'Closed' && r.bids.length).forEach((r) => a.push({ kind: 'bids', view: 'procure', req: r.id, title: reqTitle(r), text: `${r.bids.length} ${t('x_bids_received_nodot')}`, cta: t('x_compare_bids'), cls: '' }));
      S.requests.filter((r) => r.status === 'NoBids').forEach((r) => a.push({ kind: 'bids', view: 'procure', req: r.id, title: reqTitle(r), text: t('x_no_bids_yet'), cta: t('no_bids'), cls: 'ghost' }));
    }
    if (S.role === 'Supplier') S.orders.filter((o) => o.status === 'Pending Supplier Acceptance' && o.supplier === myParty()).forEach((o) => a.push({ kind: 'order', view: 'orders', order: o.id, title: o.id, text: `Waiting for your acceptance`, cta: 'Review order', cls: 'warn' }));
    if (S.role !== 'Supplier') S.orders.filter((o) => o.status === 'Dispatched' && o.receivedCum < o.committed).forEach((o) => a.push({ kind: 'order', view: 'orders', order: o.id, title: byName(o.variantId), text: `${t('x_delivered_confirm')} ${o.id}`, cta: t('x_confirm_receipt_cta'), cls: '' }));
    S.orders.forEach((o) => o.payments.filter((p) => p.status === 'Recorded' && p.recordedBy !== myParty()).forEach((p) => a.push({ kind: 'pay', view: 'orders', order: o.id, title: o.id, text: `${rs(p.amountPaise)} ${t('x_payment_to_confirm')}`, cta: t('x_check_payment'), cls: 'ghost' })));
    return a;
  }

  // ---------------- Onboarding (FR-ONB-001…008; FR-ONB-005 superseded) ----------------
  // Revised workflow: mobile OTP -> shop details -> automatic verification.
  // No manual review queue any more (the former FR-ONB-005 review is
  // replaced): GSTIN found in the test registry -> Verified; no GSTIN with
  // photo + name + location complete -> Verified; otherwise Flagged
  // ('Requires Review') with reasons. Mirrors services/api/src/verification.mjs.
  const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
  const FLAG_REASON_LABELS = {
    gstin_format_invalid: 'GSTIN format is invalid',
    gstin_not_in_test_registry: 'GST number not found',
    missing_shop_photo: 'shop photo is missing',
    missing_shop_name: 'shop name is missing',
    missing_location: 'shop location/address is missing',
    pharmacy_regulatory_gate: 'pharmacy regulatory gate (OD-06) applies',
  };
  function evaluateShopVerification(d) {
    const gstin = String(d.gstin || '').trim().toUpperCase().replace(/\s/g, '');
    if (d.category === 'Pharmacy') return { status: 'Requires Review', method: 'REGULATORY_GATE', reasons: ['pharmacy_regulatory_gate'] };
    if (gstin) {
      if (!GSTIN_RE.test(gstin)) return { status: 'Requires Review', method: 'GSTIN_DB', reasons: ['gstin_format_invalid'] };
      const found = (window.KASSIST_TEST_GSTINS || []).some((r) => r.gstin === gstin && r.status !== 'Cancelled');
      return found
        ? { status: 'Verified', method: 'GSTIN_DB', reasons: ['gstin_found_in_test_registry'] }
        : { status: 'Requires Review', method: 'GSTIN_DB', reasons: ['gstin_not_in_test_registry'] };
    }
    const reasons = [];
    if (!d.photoAttached) reasons.push('missing_shop_photo');
    if (!String(d.shopname || '').trim()) reasons.push('missing_shop_name');
    if (!String(d.address || '').trim()) reasons.push('missing_location');
    return reasons.length
      ? { status: 'Requires Review', method: 'PHOTO_NAME_LOCATION', reasons }
      : { status: 'Verified', method: 'PHOTO_NAME_LOCATION', reasons: ['photo_name_location_complete'] };
  }
  function renderOnboarding(el) {
    const step = S.ui.onbStep; const d = S.ui.onbDraft;
    const steps = ['Mobile + OTP', 'Shop details', 'Verification', 'Result'];
    el.innerHTML = `
    <h1>${t('set_up_your_shop')}</h1>
    <p class="lede">${t('x_takes_2_minutes')}</p>
    <ol class="steps">${steps.map((s, i) => `<li class="${i + 1 < step ? 'done' : ''}" ${i + 1 === step ? 'aria-current="step"' : ''}>${i + 1}. ${s}</li>`).join('')}</ol>
    ${banner('onb-banner', 'info', '')}
    ${step === 1 ? `
    <section class="card"><h2>${t('x_1_mobile_number')}</h2>
      <div class="field"><label id="lang-label">${t('language')}</label>
        <div class="seg on-page" role="group" aria-labelledby="lang-label">
          <button type="button" data-action="onb-lang" data-lang="en" aria-pressed="${S.lang === 'en'}">${t('english')}</button>
          <button type="button" data-action="onb-lang" data-lang="ta" aria-pressed="${S.lang === 'ta'}">தமிழ்</button>
        </div></div>
      <fieldset style="border:0;padding:0;margin:0 0 12px"><legend class="small" style="font-weight:700;margin-bottom:6px">${t('account_type')}</legend>
      <div class="radio-cards">
        <label><input type="radio" name="atype" value="Retailer" ${d.atype !== 'Supplier' && d.atype !== 'Staff' ? 'checked' : ''}> ${t('role_retailer')}</label>
        <label><input type="radio" name="atype" value="Supplier" ${d.atype === 'Supplier' ? 'checked' : ''}> ${t('role_supplier')}</label>
        <label><input type="radio" name="atype" value="Staff" ${d.atype === 'Staff' ? 'checked' : ''}> ${t('role_staff')}</label>
      </div></fieldset>
      <form data-form="otp-request"><div class="field"><label for="ob-mobile">${t('mobile_number')}</label>
        <input id="ob-mobile" name="mobile" type="tel" inputmode="tel" autocomplete="tel" value="${esc(d.mobile || '')}" placeholder="+91 ">
        <div class="hint">${t('x_code_expires_in_10_minutes')}</div></div>
        <button class="btn" type="submit">${t('send_otp')}</button></form>
      <form data-form="otp-verify" ${d.otpSent ? '' : 'hidden'} style="margin-top:14px">
        <div class="field"><label for="ob-otp">${t('enter_the_code')}</label>
          <input id="ob-otp" name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="${t('ph_6_digit_code')}">
          ${API.live && !API.demoAuth ? '' : `<div class="hint">${t('demo')} code: <strong>123456</strong></div>`}</div>
        <button class="btn" type="submit">${t('verify_code')}</button>
        <button class="linkbtn" type="button" data-action="onb-resend">${t('resend_code')}</button></form>
      <div class="tiny" id="otp-attempts">${S.ui.otpAttempts ? `Wrong code (${S.ui.otpAttempts}). Try again.` : ''}</div>
    </section>` : ''}
    ${step === 2 ? `
    <section class="card"><h2>${t('x_2_shop_details')}</h2>
      <form data-form="onb-type">${S.roleFromServer ? `<p class="small">${t('account_type')}: <strong>${esc(S.role)}</strong></p>` : `<fieldset style="border:0;padding:0;margin:0 0 12px"><legend class="small" style="font-weight:700;margin-bottom:6px">${t('account_type')}</legend>
      <div class="radio-cards">
        <label><input type="radio" name="atype" value="Retailer" ${d.atype !== 'Supplier' ? 'checked' : ''}> Retailer</label>
        <label><input type="radio" name="atype" value="Supplier" ${d.atype === 'Supplier' ? 'checked' : ''}> Supplier</label>
      </div></fieldset>`}
      <fieldset style="border:0;padding:0;margin:0 0 12px"><legend class="small" style="font-weight:700;margin-bottom:6px">${t('shop_category')}</legend>
      <div class="radio-cards">
        <label><input type="radio" name="category" value="Grocery" ${d.category !== 'Pharmacy' && d.category !== 'Others' ? 'checked' : ''}> Grocery</label>
        <label><input type="radio" name="category" value="Pharmacy" ${d.category === 'Pharmacy' ? 'checked' : ''}> Pharmacy</label>
        <label><input type="radio" name="category" value="Others" ${d.category === 'Others' ? 'checked' : ''}> Others</label>
      </div></fieldset>
      <div class="field"><label for="ob-shopname">${t('shop_business_name')}</label><input id="ob-shopname" name="shopname" value="${esc(d.shopname || '')}" required></div>
      <div class="field"><label for="ob-address">${t('shop_address')}</label><textarea id="ob-address" name="address" required>${esc(d.address || '')}</textarea></div>
      <div class="field"><button class="btn small ghost" type="button" data-action="onb-geolocate">${t('use_my_current_location')}</button> <span class="tiny" id="onb-geo-status">${d.lat != null && d.lng != null ? 'Location captured ✓' : ''}</span></div>
      <div id="pharmacy-note">${d.category === 'Pharmacy' ? `<div class="banner warn">${t('pharmacy_shops_need_a_licence_check_first')}</div>` : ''}</div>
      <div class="row"><button class="btn ghost" type="button" data-action="onb-back">${t('back')}</button><span class="spacer"></span><button class="btn" type="submit">${t('continue')}</button></div></form></section>` : ''}
    ${step === 3 ? `
    <section class="card"><h2>${t('x_3_verification')}</h2>
      <p class="small">${t('x_with_gstin_verified_automatically_without_gstin_shop_photo_name_address_needed')}</p>
      <form data-form="onb-evidence">
      <div class="field"><label for="ob-gstin">${t('gstin_optional')}</label>
        <input id="ob-gstin" name="gstin" value="${esc(d.gstin || '')}" placeholder="33ABCDE1234F1Z5" aria-describedby="gstin-err gstin-hint">
        <div class="hint" id="gstin-hint">${t('demo_gstin_works_for_this_preview')}</div>
        <div class="err" id="gstin-err" role="alert" hidden></div></div>
      <div class="field" style="margin-top:10px"><label for="ob-photo">${t('shop_photo')} ${d.gstin ? '(optional)' : '(needed)'}</label>
        <input id="ob-photo" name="photo" type="file" accept="image/*">
        <button class="btn small ghost" type="button" data-action="native-photo" data-target="onb" style="margin-top:8px">${t('take_photo')}</button>
        <div class="hint">${t('x_needed_without_gstin')}${d.photoAttached ? ` <strong>${t('x_photo_attached')}</strong>` : ''}</div>
        <div id="ob-photo-preview">${d.photoDataUrl ? `<img alt="Captured shop photo" style="max-width:100%;border-radius:6px;border:1px solid var(--line);margin-top:8px" src="${d.photoDataUrl}">` : ''}</div></div>
      <label class="toggle-row"><input type="checkbox" name="locConsent" ${d.locConsent === false ? '' : 'checked'}> ${t('x_share_my_shop_location')}</label>
      <div class="row" style="margin-top:12px"><button class="btn ghost" type="button" data-action="onb-back">${t('back')}</button><span class="spacer"></span><button class="btn" type="submit">${t('continue')}</button></div></form></section>` : ''}
    ${step === 4 ? `
    <section class="card"><h2>${t('x_4_result')}</h2>
      <dl class="kv">
        <dt>${t('mobile')}</dt><dd>${esc(d.mobile || '—')} <span class="chip ok">${t('phone_verified')}</span></dd>
        <dt>${t('type')}</dt><dd>${esc(d.atype || 'Retailer')} · ${esc(d.category || 'Grocery')}</dd>
        <dt>${t('gstin')}</dt><dd>${esc(d.gstin || t('x_not_provided_photo_route'))}</dd>
        <dt>${t('shop')}</dt><dd>${esc(d.shopname || '—')}<br><span class="small">${esc(d.address || '')}</span></dd>
        <dt>${t('shop_photo')}</dt><dd>${d.photoAttached ? t('x_attached') : t('x_not_provided')}</dd>
        <dt>${t('location')}</dt><dd>${d.locConsent === false ? 'Address only' : 'Shared'}</dd>
      </dl>
      <div class="banner info" style="margin-top:12px">${t('x_we_check_automatically_if_something_is_missing_fix_it_above_and_try_again')}</div>
      <div class="row wrap"><button class="btn ghost" type="button" data-action="onb-back">${t('back')}</button><span class="spacer"></span>
      <button class="btn" type="button" data-action="onb-submit">${t('verify_now')}</button></div>
      <div id="onb-done" hidden></div>
    </section>` : ''}`;
    const photo = el.querySelector('#ob-photo');
    if (photo) photo.addEventListener('change', () => {
      const box = el.querySelector('#ob-photo-preview');
      if (photo.files && photo.files[0]) {
        S.ui.onbDraft.photoAttached = true; S.ui.onbDraft.photoName = photo.files[0].name; save();
        box.innerHTML = `<img alt="Shop photo preview" style="max-width:100%;border-radius:6px;border:1px solid var(--line)" src="${URL.createObjectURL(photo.files[0])}">`;
      }
    });
  }

  // ---------------- Home ----------------
  function supplierReviewsHTML() {
    const mine = myParty();
    const fromOrders = S.orders.filter((o) => o.supplier === mine && o.review && o.review.direction !== 'Supplier')
      .map((o) => ({ by: o.retailer, stars: o.review.overall, text: o.review.comment || '', orderId: o.id }));
    const dir = supplierDirectoryFor(mine);
    const reviews = [...fromOrders, ...(dir.reviews || []).map((r) => ({ by: r.by, stars: r.stars, text: r.text, orderId: '' }))];
    const avg = reviews.length ? (reviews.reduce((s, r) => s + (r.stars || 0), 0) / reviews.length).toFixed(1) : null;
    return `<section class="card"><h2>${t('reviews')}</h2>
      ${reviews.length ? `<p class="small">${t('average_rating')} <strong>★ ${avg}</strong> · ${reviews.length} ${t('x_reviews_word')}</p>` : `<p class="small">${t('no_reviews_yet')}</p>`}
      ${reviews.map((r) => `<div style="padding:8px 0;border-bottom:1px solid var(--line)"><strong>${'★'.repeat(r.stars || 0)}${'☆'.repeat(Math.max(0, 5 - (r.stars || 0)))}</strong> <span class="small">by ${esc(r.by)}${r.orderId ? ` · ${esc(r.orderId)}` : ''}</span><br><span class="small">${esc(r.text || 'No comment')}</span></div>`).join('')}
    </section>`;
  }
  function renderHome(el) {
    refreshLowStockLive();
    refreshVariantsLive();
    refreshMovementsLive();
    if (S.role === 'Staff') {
      const sales = [...S.movements].filter((m) => m.type === 'Sale').sort((a, b) => b.at.localeCompare(a.at));
      el.innerHTML = `
      <h1>${t('home_title')}</h1>
      ${banner('home-banner', 'ok', '')}
      <section class="card"><h2>${t('recent_sales')}</h2>
        ${sales.length ? `<div class="scrollx"><table class="data"><thead><tr><th>${t('item')}</th><th>${t('type')}</th><th class="num">${t('change')}</th><th class="num">${t('balance')}</th><th>${t('when')}</th><th></th></tr></thead><tbody>
        ${sales.map(movementRowHTML).join('')}
        </tbody></table></div>` : `<p class="small">${t('no_sales_yet')}</p>`}
      </section>`;
      return;
    }
    const low = S.variants.filter((v) => flagOf(v) !== 'ok').sort((a, b) => a.qty - b.qty);
    const actions = pendingActions();
    const recent = [...S.movements].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5);
    const unread = S.notifications.filter((n) => !n.read).length;
    el.innerHTML = `
    <h1>${t('home_title')}</h1>
    <p class="small">${esc(S.shop.name)} · ${esc(S.shop.category)}</p>
    ${banner('home-banner', 'ok', '')}
    ${S.role === 'Supplier' ? `
    <section class="card"><h2>${t('supplier_counter')}</h2>
      <p class="small">Area: ${esc(S.supplier.areaText)} · Updated ${ago(S.supplier.updatedAt)}</p>
      <div class="row wrap">
        <button class="btn" type="button" data-action="go" data-view="requests">${t('open_requests_to_bid')}</button>
        <button class="btn ghost" type="button" data-action="go" data-view="orders">${t('my_orders')}</button>
      </div></section>` : ''}
    ${(() => { const todo = actions.filter((a) => a.kind !== 'bids'); const row = (a) => `<div class="row between" style="padding:7px 0;border-bottom:1px solid var(--line)">
        <span><strong>${esc(a.title)}</strong><br><span class="small">${esc(a.text)}</span></span>
        <button class="btn small ${a.cls}" type="button" data-action="goto-action" data-view="${a.view}" data-order="${a.order || ''}" data-req="${a.req || ''}" data-variant="${a.variant || ''}">${esc(a.cta)}</button></div>`;
      return todo.length ? `<section class="card"><h2>${t('actions_title')} (${todo.length})</h2>${todo.map(row).join('')}</section>` : `<section class="card"><p style="margin:0"><strong>${t('all_done_for_now')}</strong></p></section>`; })()}
    ${(() => { const bids = actions.filter((a) => a.kind === 'bids'); if (!bids.length) return ''; return `<section class="card"><h2>${t('x_compare_bids')} (${bids.length})</h2>
      ${bids.map((a) => `<div class="row between" style="padding:7px 0;border-bottom:1px solid var(--line)">
        <span><strong>${esc(a.title)}</strong><br><span class="small">${esc(a.text)}</span></span>
        <button class="btn small ${a.cls}" type="button" data-action="goto-action" data-view="${a.view}" data-req="${a.req || ''}">${esc(a.cta)}</button></div>`).join('')}
    </section>`; })()}
    ${S.role === 'Supplier' ? supplierReviewsHTML() : `
    <section class="card"><h2>${t('recent_title')}</h2>
      <div class="scrollx"><table class="data"><thead><tr><th>${t('item')}</th><th>${t('type')}</th><th class="num">${t('change')}</th><th class="num">${t('balance')}</th><th>${t('when')}</th><th></th></tr></thead><tbody>
      ${recent.map(movementRowHTML).join('')}
      </tbody></table></div>
      <p class="tiny" style="margin:10px 0 0">${t('reconciles_note')}</p>
    </section>`}`;
  }

  // ---------------- Inventory ----------------
  function matchingVariants(q) {
    q = (q || '').toLowerCase();
    return S.variants.filter((v) => !q || v.name.toLowerCase().includes(q) || (v.nameTa || '').toLowerCase().includes(q) || v.brand.toLowerCase().includes(q) || v.aliases.some((a) => a.toLowerCase().includes(q)));
  }
  function renderInventory(el) {
    refreshVariantsLive();
    const list = matchingVariants(S.ui.invQuery).filter((v) => S.ui.invFilter === 'all' || (S.ui.invFilter === 'low' ? flagOf(v) === 'low' : flagOf(v) === S.ui.invFilter));
    const sel = S.ui.selectedVariant ? variant(S.ui.selectedVariant) : null;
    el.innerHTML = `
    <h1>${t('stock')}</h1>
    ${banner('inv-banner', 'ok', '')}
    <div class="stock-actions">
      <button class="btn" type="button" data-action="stock-add-open">${t('add_stock')}</button>
      <button class="btn ghost" type="button" data-action="stock-count-open">${t('count_stock')}</button>
      <button class="btn ghost" type="button" data-action="stock-new-open">${t('new_item')}</button>
    </div>
    <div class="searchbox" style="margin-bottom:10px">${ICONS.search}<input type="search" id="inv-search" value="${esc(S.ui.invQuery)}" placeholder="${t('search_stock')}" aria-label="${t('aria_search_stock')}"></div>
    <div class="seg on-page" role="group" aria-label="${t('aria_filter')}" style="margin-bottom:12px">
      ${['all', 'low', 'out', 'ok'].map((f) => `<button type="button" data-action="inv-filter" data-f="${f}" aria-pressed="${S.ui.invFilter === f}">${f === 'all' ? t('x_filter_all') : f === 'low' ? t('x_low_word') : f === 'out' ? t('x_filter_out') : t('in_stock')}</button>`).join('')}
    </div>
    <div id="inv-list">${list.map((v) => `
      <button class="irow" type="button" data-action="open-variant" data-id="${v.id}" aria-expanded="${sel && sel.id === v.id}">
        <span class="row between wrap"><span class="name">${esc(vname(v))}${v.provisional ? ` <span class="chip warnline">${t('your_item')}</span>` : ''}</span>
        <span>${v.pricePaise != null ? `<strong>${rs(v.pricePaise)}</strong> · ` : ''}${flagChip(v)}</span></span>
        <span class="small">${esc(v.shelf)} · ${t('alert_at')} ${v.threshold}</span>
        <span class="qtybar ${flagOf(v)}"><i style="width:${Math.max(2, Math.min(100, v.threshold ? (v.qty / (v.threshold * 3)) * 100 : v.qty ? 100 : 2))}%"></i></span>
      </button>`).join('') || `<div class="card empty"><div class="big">${t('not_found')}</div>${t('try_another_name')}</div>`}</div>`;
    const search = el.querySelector('#inv-search');
    search.addEventListener('input', () => { S.ui.invQuery = search.value; save(); const keep = search.value; renderInventoryKeepFocus(el, keep); });
  }
  function renderInventoryKeepFocus(el, q) {
    renderInventory(el);
    const s = el.querySelector('#inv-search'); if (s) { s.focus(); s.setSelectionRange(q.length, q.length); }
  }
  function variantListOptions() {
    return `<datalist id="stock-items">${S.variants.map((v) => `<option value="${esc(vname(v))}">`).join('')}</datalist>`;
  }
  function findVariantByName(name) {
    const n = String(name || '').trim().toLowerCase();
    return S.variants.find((v) => v.name.toLowerCase() === n || (v.nameTa || '').toLowerCase() === n) || null;
  }
  function stockAddFormHTML() {
    return `<section class="card" style="margin:0"><form data-form="inventory-add">
      <div class="field"><label for="ia-variant">${t('item')}</label>
        <input id="ia-variant" name="variantName" list="stock-items" required placeholder="${t('ph_type_item_name')}" autocomplete="off">${variantListOptions()}</div>
      <div class="grid two">
        <div class="field"><label for="ia-qty">${t('quantity')}</label><input id="ia-qty" name="qty" type="number" min="1" value="10" inputmode="numeric" required></div>
        <div class="field"><label for="ia-kind">${t('kind')}</label><select id="ia-kind" name="kind"><option value="Opening">${t('manual_init')}</option><option value="Purchase" selected>${t('manual_purchase')}</option></select></div>
      </div>
      <button class="btn" type="submit">${t('add_stock')}</button>
    </form></section>`;
  }
  function stockCountFormHTML() {
    return `<section class="card" style="margin:0"><form data-form="reconcile">
      <div class="field"><label for="rc-variant">${t('item')}</label>
        <input id="rc-variant" name="variantName" list="stock-items" required placeholder="${t('ph_type_item_name')}" autocomplete="off">${variantListOptions()}</div>
      <div class="field"><label for="rc-counted">${t('counted_quantity')}</label><input id="rc-counted" name="counted" type="number" min="0" value="0" inputmode="numeric" required></div>
      <button class="btn" type="submit">${t('fix_count')}</button>
    </form></section>`;
  }
  function newItemFormHTML() {
    return `<section class="card" style="margin:0"><form data-form="proposal">
      <div class="field"><label for="pp-name">${t('name')}</label><input id="pp-name" name="name" required placeholder="${t('ph_e_g_millet_mix_500_g')}"></div>
      <div class="field"><label for="pp-name-ta">${t('x_tamil_name_optional')}</label><input id="pp-name-ta" name="nameTa" placeholder="எ.கா. வெல்லம் 1 கிலோ"></div>
      <div class="grid two">
        <div class="field"><label for="pp-price">${t('price_x')} (₹)</label><input id="pp-price" name="price" type="number" min="0" step="0.01" placeholder="0.00" inputmode="decimal"></div>
        <div class="field"><label for="pp-threshold">${t('x_alert_at')}</label><input id="pp-threshold" name="threshold" type="number" min="0" value="0" inputmode="numeric"></div>
      </div>
      <div class="grid two">
        <div class="field"><label for="pp-rack">${t('rack_optional')}</label><input id="pp-rack" name="rack" type="number" min="0" placeholder="3" inputmode="numeric"></div>
        <div class="field"><label for="pp-shelf">${t('shelf_optional')}</label><input id="pp-shelf" name="shelf" type="number" min="0" placeholder="2" inputmode="numeric"></div>
      </div>
      <div class="field"><label for="pp-qty">${t('quantity')}</label><input id="pp-qty" name="qty" type="number" min="0" value="0" inputmode="numeric" required></div>
      <button class="btn" type="submit">${t('save_to_stock')}</button>
    </form></section>`;
  }
  function variantDetailHTML(v) {
    return `<section class="card" id="variant-detail" style="margin:0"><div class="row between wrap"><h2 style="margin:0">${esc(vname(v))}</h2>${flagChip(v)}</div>
    ${v.provisional ? `<p class="small"><span class="chip warnline">${t('your_item')}</span></p>` : ''}
    <dl class="kv">
      <dt>${t('in_stock')}</dt><dd><strong>${v.qty}</strong></dd>
      <dt>${t('price_x')}</dt><dd>${v.pricePaise != null ? rs(v.pricePaise) : '<span class="chip warnline">' + t('no_sp') + '</span>'}</dd>
      <dt>${t('alert_at')}</dt><dd>${v.threshold}</dd>
      <dt>${t('shelf_x')}</dt><dd>${esc(v.shelf)}</dd>
      <dt>${t('sold')}</dt><dd>${v.sold7} ${t('x_this_week')} · ${v.sold30} ${t('x_this_month')}</dd>
    </dl>
    <hr class="divider"><h3>${t('price_place')}</h3>
    <form data-form="variant-update">
      <input type="hidden" name="variantId" value="${v.id}">
      <div class="grid two">
        <div class="field"><label for="vu-price">${t('price_x')} (₹)</label><input id="vu-price" name="price" type="number" min="0" step="0.01" value="${v.pricePaise != null ? v.pricePaise / 100 : ''}"></div>
        <div class="field"><label for="vu-threshold">${t('alert_at')}</label><input id="vu-threshold" name="threshold" type="number" min="0" value="${v.threshold}"></div>
      </div>
      <div class="grid two">
        <div class="field"><label for="vu-rack">${t('rack')}</label><input id="vu-rack" name="rack" type="number" min="0" value="${esc(parseRackShelf(v.shelf).rack)}" inputmode="numeric"></div>
        <div class="field"><label for="vu-shelf">${t('shelf_x')}</label><input id="vu-shelf" name="shelf" type="number" min="0" value="${esc(parseRackShelf(v.shelf).shelf)}" inputmode="numeric"></div>
      </div>
      <button class="btn" type="submit">${t('save')}</button>
    </form></section>`;
  }

  // ---------------- Sell: voice (FR-VOI) + OCR (FR-INV-002/006) ----------------
  // Confirm-only sale entry: searchable product name + Qty + Confirm.
  // There is no draft step; confirming records the sale immediately and it
  // shows in Recent sales on Home (Retailer and Staff alike).

  // Tamil-script number/unit words -> latin digits/units, so the server
  // /voice/draft parser (romanised TA words) and the local fallback both
  // understand ta-IN STT output like "இரண்டு கிலோ ஆட்டா".
  const TA_NUM_WORDS = [['ஒன்று', '1'], ['இரண்டு', '2'], ['மூன்று', '3'], ['நான்கு', '4'], ['ஐந்து', '5'], ['ஆறு', '6'], ['ஏழு', '7'], ['எட்டு', '8'], ['ஒன்பது', '9'], ['பத்து', '10'], ['கிலோ', 'kg'], ['கிராம்', 'g'], ['லிட்டர்', 'litre'], ['மில்லி', 'ml']];
  const normalizeTamilNumbers = (text) => { let out = String(text || ''); for (const [ta, dx] of TA_NUM_WORDS) out = out.split(ta).join(dx); return out; };
  const LOCAL_NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, onnu: 1, rendu: 2, irandu: 2, moonu: 3, naalu: 4, anju: 5, aaru: 6, ezhu: 7, ettu: 8, onbadhu: 9, pathu: 10 };
  const LOCAL_UNITS = new Set(['kg', 'kilo', 'g', 'gram', 'grams', 'litre', 'liter', 'l', 'ml', 'piece', 'pieces', 'pc', 'packet', 'pack', 'box', 'dozen']);
  // Demo/offline fallback parser (same line shape as API.voice.draft):
  // "two kg atta, onnu litre milk" -> [{rawText:'atta',qty:2,variantId}, ...]
  function parseVoiceLocal(text) {
    const out = [];
    for (const segment of String(text || '').split(/[,;\n+]|\s+and\s+/i).map((s) => s.trim()).filter(Boolean)) {
      let qty = null; const rest = [];
      for (const token of segment.split(/\s+/)) {
        const clean = token.toLowerCase().replace(/[^a-z0-9.]/g, '');
        if (qty === null) {
          if (/^\d+(\.\d+)?$/.test(clean)) { qty = Number(clean); continue; }
          if (LOCAL_NUM_WORDS[clean] != null) { qty = LOCAL_NUM_WORDS[clean]; continue; }
        }
        if (LOCAL_UNITS.has(clean)) continue;
        rest.push(token);
      }
      if (qty === null) continue;
      const rawText = rest.join(' ').trim();
      let variantId = null;
      if (rawText) { const hits = matchingVariants(rawText); if (hits.length === 1) variantId = hits[0].id; else { const byNameHit = findVariantByName(rawText); if (byNameHit) variantId = byNameHit.id; } }
      out.push({ rawText, qty, variantId, resolution: variantId ? 'Resolved' : 'Unresolved' });
    }
    return out;
  }
  function renderSell(el) {
    refreshVariantsLive();
    el.innerHTML = `
    <h1>${t('voice_title')}</h1>
    <p class="lede">${t('voice_hint')}</p>
    ${banner('sell-banner', 'ok', '')}
    <section class="card"><h2>${t('voice_sale')}</h2>
      ${S.consents.mic ? '' : `<div class="banner warn">${t('x_mic_is_off_turn_it_on_in_profile_or_pick_the_product_below')}</div>`}
      <button class="ptt" id="ptt" type="button" aria-describedby="ptt-note">
        ${ICONS.mic}<span id="ptt-label">${t('tap_to_record')}</span></button>
      <div class="tiny" id="ptt-note" style="margin-top:6px">${t('x_stt_hint')}</div>
      <div id="voice-transcript"></div>
      <form data-form="sale-manual" style="margin-top:12px">
        <div class="field"><label for="sm-variant">${t('name_of_the_product')}</label>
          <input id="sm-variant" name="variantName" list="stock-items" required placeholder="${t('ph_search_product_name')}" autocomplete="off">${variantListOptions()}
          <div class="hint">${t('x_start_typing_to_search_then_tap_a_result_to_select_it')}</div></div>
        <div class="field"><label for="sm-qty">${t('x_qty')}</label>
          <input id="sm-qty" name="qty" type="number" min="1" value="1" inputmode="numeric" required></div>
        <button class="btn" type="submit">${t('confirm_sale')}</button>
      </form>
      <p class="tiny" style="margin-top:8px">${t('x_confirming_records_the_sale_right_away_it_appears_in_recent_sales_on_home')}</p>
    </section>
    <section class="card"><h2>${t('ocr_title')}</h2>
      <p class="small">${t('ocr_hint')}</p>
      <form data-form="ocr-start">
        <div class="field"><label for="ocr-photo">${t('bill_photo')}</label><input id="ocr-photo" name="photo" type="file" accept="image/*"></div>
        <div id="ocr-preview">${S.ui.ocrPhotoDataUrl ? `<img alt="Captured bill photo" style="max-width:100%;border-radius:6px;border:1px solid var(--line);margin-top:8px" src="${S.ui.ocrPhotoDataUrl}">` : ''}</div>
        <button class="btn ghost" type="button" data-action="native-photo" data-target="ocr">${t('take_photo')}</button>
        <button class="btn" type="submit">${t('read_lines')}</button>
      </form>
      <div id="ocr-batch" style="margin-top:12px">${S.ocrBatch ? ocrBatchHTML(S.ocrBatch) : ''}</div>
    </section>`;
    const ptt = el.querySelector('#ptt');
    const box = el.querySelector('#voice-transcript');
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;
    let pressTimer = null, rec = null, recorder = null, audioChunks = [], finalText = '', handled = false, voiceLines = [];
    const showVoice = (html) => { if (box) box.innerHTML = html; };
    const fillFromLine = (ln) => { const inp = el.querySelector('#sm-variant'); const q = el.querySelector('#sm-qty'); if (!inp || !ln) return; const v = ln.variantId ? variant(ln.variantId) : null; inp.value = v ? vname(v) : ln.rawText; if (q) q.value = Math.max(1, Math.round(ln.qty || 1)); inp.focus(); };
    const renderVoiceLines = (text, lines) => {
      voiceLines = lines;
      showVoice(`<div class="transcript"><strong>${t('x_heard')}</strong> ${esc(text)}</div>` + (lines.length ? `<div class="tiny" style="margin:6px 0">${t('x_tap_line_fill')}</div>` + lines.map((l, i) => `<button type="button" class="btn small ghost" style="margin:0 4px 4px 0" data-voice-line="${i}">${esc(l.rawText)} · ${l.qty}</button>`).join('') : ''));
      if (box) box.querySelectorAll('[data-voice-line]').forEach((b) => b.addEventListener('click', () => fillFromLine(voiceLines[Number(b.dataset.voiceLine)])));
      if (lines.length === 1) fillFromLine(lines[0]);
    };
    const handleTranscript = async (text) => {
      if (handled || !text.trim()) return; handled = true;
      const norm = normalizeTamilNumbers(text);
      let lines = null;
      try { const d = await API.voice.draft(norm, (await ensureShopId()) || undefined); if (d) lines = d.map((l) => ({ rawText: l.spoken || l.rawText, qty: l.qty, variantId: l.variantId, resolution: l.status })); } catch (_e) { /* local fallback below */ }
      if (!lines || !lines.length) lines = parseVoiceLocal(norm);
      else {
        // Server lines left Unresolved/Ambiguous still get the local match
        // (e.g. Tamil-script item names the server resolver cannot read).
        const local = parseVoiceLocal(norm);
        lines = lines.map((l, i) => {
          if (l.variantId) return l;
          const hit = (local[i] && local[i].variantId ? local[i] : null) || local.find((x) => x.variantId && x.rawText && l.rawText && x.rawText.toLowerCase() === String(l.rawText).toLowerCase());
          return hit ? { ...l, variantId: hit.variantId, resolution: 'Resolved' } : l;
        });
      }
      renderVoiceLines(text, lines);
    };
    const startRec = () => {
      if (!S.consents.mic) {
        // Never fail silently: point at the typed fallback on this screen.
        showVoice(`<div class="transcript">${t('x_mic_is_off_turn_it_on_in_profile_or_pick_the_product_below')}</div>`);
        const inp = el.querySelector('#sm-variant'); if (inp) inp.focus();
        return;
      }
      // No speech recognition in this WebView: say so and fall back to typing
      // immediately — do not enter recording state or record discarded audio.
      if (!SR) {
        showVoice(`<div class="transcript">${t('x_stt_unavailable')}</div>`);
        const inp = el.querySelector('#sm-variant'); if (inp) inp.focus();
        return;
      }
      try { if (navigator.vibrate) navigator.vibrate(60); } catch (_e) { /* vibration unsupported */ }
      ptt.classList.add('recording'); el.querySelector('#ptt-label').textContent = t('x_listening');
      finalText = ''; handled = false;
      pressTimer = setTimeout(() => endRec(), 60000);
      // Audio capture for the server Transcribe pipeline (upload parked in
      // API.voice.uploadAudio until the presign route lands — harmless).
      // Best-effort and NOT awaited: a hung mic-permission prompt must
      // never block device STT below from starting.
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia && typeof MediaRecorder !== 'undefined') (async () => {
        try {
          const stream = await Promise.race([
            navigator.mediaDevices.getUserMedia({ audio: true }),
            new Promise((_res, rej) => setTimeout(() => rej(new Error('mic-timeout')), 3000)),
          ]);
          if (!ptt.classList.contains('recording')) { stream.getTracks().forEach((tr) => tr.stop()); return; }
          audioChunks = [];
          recorder = new MediaRecorder(stream);
          recorder.ondataavailable = (e) => { if (e.data && e.data.size) audioChunks.push(e.data); };
          recorder.onstop = () => { try { stream.getTracks().forEach((tr) => tr.stop()); } catch (_e) { /* already stopped */ } const blob = audioChunks.length ? new Blob(audioChunks, { type: recorder.mimeType || 'audio/webm' }) : null; if (blob) API.voice.uploadAudio(blob, { draftId: uid('draft') }).catch(() => {}); };
          recorder.start();
        } catch (e) {
          // Recorder is optional, but a denied mic permission is actionable
          // and will fail STT too — surface it instead of swallowing it.
          if (e && e.name === 'NotAllowedError') showVoice(`<div class="transcript">${t('x_stt_mic_denied')}</div>`);
        }
      })();
      try {
        rec = new SR();
        rec.lang = S.lang === 'ta' ? 'ta-IN' : 'en-IN';
        rec.interimResults = true;
        rec.maxAlternatives = 1;
        rec.onresult = (ev) => { let interim = ''; for (let i = ev.resultIndex || 0; i < ev.results.length; i++) { const r = ev.results[i]; const txt = (r[0] && r[0].transcript) || ''; if (r.isFinal) finalText += txt; else interim += txt; } const heard = (finalText + interim).trim(); if (heard) showVoice(`<div class="transcript"><strong>${t('x_heard')}</strong> ${esc(heard)}</div>`); };
        rec.onerror = (ev) => { const code = ev && ev.error; if (code === 'not-allowed' || code === 'service-not-allowed') showVoice(`<div class="transcript">${t('x_stt_mic_denied')}</div>`); else if (code === 'no-speech') showVoice(`<div class="transcript">${t('x_stt_no_speech')}</div>`); else if (code === 'audio-capture' || code === 'network') showVoice(`<div class="transcript">${t('x_stt_unavailable')}</div>`); };
        rec.onend = () => {
          if (finalText.trim()) handleTranscript(finalText);
          else if (ptt.classList.contains('recording')) { endRec(); showVoice(`<div class="transcript">${t('x_stt_no_speech')}</div>`); }
        };
        rec.start();
      } catch (_e) { endRec(); showVoice(`<div class="transcript">${t('x_stt_unavailable')}</div>`); }
    };
    const endRec = () => {
      if (!ptt.classList.contains('recording')) return;
      ptt.classList.remove('recording'); clearTimeout(pressTimer);
      el.querySelector('#ptt-label').textContent = t('tap_to_record');
      try { if (rec) rec.stop(); } catch (_e) { /* already stopped */ }
      try { if (recorder && recorder.state !== 'inactive') recorder.stop(); } catch (_e) { /* already stopped */ }
      rec = null; recorder = null;
      if (!finalText.trim() && box && !box.innerHTML) showVoice(`<div class="transcript"><strong>${t('stopped')}</strong> ${t('x_pick_the_product_and_quantity_below_then_confirm')}</div>`);
    };
    ptt.addEventListener('click', () => { if (ptt.classList.contains('recording')) endRec(); else startRec(); });
    const photo = el.querySelector('#ocr-photo');
    if (photo) photo.addEventListener('change', () => { const box = el.querySelector('#ocr-preview'); if (photo.files && photo.files[0]) box.innerHTML = `<img alt="Register photo preview" style="max-width:100%;border-radius:6px;border:1px solid var(--line)" src="${URL.createObjectURL(photo.files[0])}">`; });
  }

  function ocrBatchHTML(b) {
    const uncertainLeft = b.lines.some((l) => !l.reviewed && l.confidence < 0.8);
    return `<h3>${t('check_these_lines')}</h3>
    <p class="tiny">${t('fix_any_wrong_line_then_confirm')}</p>
    <form data-form="ocr-confirm">
    ${b.lines.map((l, i) => `<div class="card" style="margin-bottom:8px">
      <div class="row between wrap"><span><strong>${esc(l.rawText)}</strong></span>
      <span class="chip ${l.confidence >= 0.8 ? 'ok' : 'warnline'}">${Math.round(l.confidence * 100)}% match</span></div>
      <div class="row wrap" style="margin-top:8px">
        <select name="lvar${i}" aria-label="Variant for line ${i + 1}" style="width:auto;flex:1;min-width:180px">${S.variants.filter((v) => !v.provisional).map((v) => `<option value="${v.id}" ${v.id === l.variantId ? 'selected' : ''}>${esc(vname(v))}</option>`).join('')}</select>
        ${stepper('lqty' + i, l.qty)}
        <label class="small"><input type="checkbox" name="lrev${i}" ${l.reviewed ? 'checked' : ''} data-action-change="ocr-reviewed"> reviewed</label>
        <label class="small"><input type="checkbox" name="luse${i}" checked> include</label>
      </div>
      ${l.confidence < 0.8 ? `<div class="tiny" style="margin-top:4px">${t('x_not_sure_about_this_line_please_check')}</div>` : ''}
    </div>`).join('')}
    <button class="btn" type="submit" ${uncertainLeft ? `disabled title="${t('aria_check_unsure_lines_first')}"` : ''}>${t('confirm')}</button>
    ${uncertainLeft ? `<span class="tiny">${t('check_the_unsure_lines_first')}</span>` : ''}
    </form>`;
  }

  // ---------------- Procure: requests, bid cards (FR-BID) ----------------
  const marginOf = (r, b) => {
    const sp = variant(r.variantId) && variant(r.variantId).pricePaise;
    if (sp == null) return null;
    const margin = sp - b.unitPaise;
    return { margin, grossPct: (margin / sp) * 100, markupPct: (margin / b.unitPaise) * 100 };
  };
  function syncReqLinesFromDOM() {
    const form = document.querySelector('form[data-form="request-new"]');
    if (!form || !S.ui.reqLines) return;
    S.ui.reqLines.forEach((ln, i) => {
      const q = formVal(form, 'rlQty' + i); if (q !== '') ln.qty = parseInt(q, 10) || 0;
      const vs = formVal(form, 'rlVariant' + i); if (vs) ln.variantId = vs;
    });
  }
  function renderProcure(el) {
    refreshVariantsLive();
    refreshRetailerRequestsLive();
    if (!S.ui.reqLines || !S.ui.reqLines.length) {
      const preferred = S.variants.find((v) => v.id === S.ui.selectedVariant && !v.provisional) || S.variants.find((v) => !v.provisional) || {};
      S.ui.reqLines = [{ variantId: preferred.id || '', qty: 25 }];
    }
    const reqLines = S.ui.reqLines;
    const supplierQuery = (S.ui.supplierQuery || '').toLowerCase();
    const nearbySuppliers = supplierFacts().filter((s) => !supplierQuery || s.name.toLowerCase().includes(supplierQuery));
    const sel = S.ui.selectedRequest ? S.requests.find((r) => r.id === S.ui.selectedRequest) : null;
    el.innerHTML = `
    <h1>${t('procure_title')}</h1>
    <p class="lede">${t('suppliers_see_your_area_only_not_your_address')}</p>
    ${banner('proc-banner', 'ok', '')}
    <section class="card"><h2>${t('new_request')}</h2>
      <form data-form="request-new">
        ${reqLines.map((ln, i) => `<div class="row wrap" style="align-items:flex-end;margin-bottom:8px">
          <div class="field" style="flex:2;min-width:170px"><label for="rl-v${i}">${t('item')}${reqLines.length > 1 ? ' ' + (i + 1) : ''}</label>
          <select id="rl-v${i}" name="rlVariant${i}">${S.variants.filter((v) => !v.provisional || v.id === ln.variantId).map((v) => `<option value="${v.id}" ${v.id === ln.variantId ? 'selected' : ''}>${esc(vname(v))}</option>`).join('')}</select></div>
          <div class="field" style="flex:1;min-width:110px"><label>${t('quantity')}</label>${stepper('rlQty' + i, ln.qty)}</div>
          ${reqLines.length > 1 ? `<button class="btn small ghost" type="button" data-action="reqline-remove" data-i="${i}">${t('remove')}</button>` : ''}
        </div>`).join('')}
        <div class="row wrap" style="margin-bottom:12px"><button class="btn small ghost" type="button" data-action="reqline-add">${t('add_item')}</button></div>
        <div class="field"><label for="rn-urgency">${t('urgency')}</label><select id="rn-urgency" name="urgency"><option>${t('normal')}</option><option>${t('emergency_x')}</option></select></div>
        <div class="field"><label for="rn-close">${t('x_closes_at_date_time')}</label>
          <input id="rn-close" name="closesAt" type="datetime-local" required value="${dtLocalValue(new Date(Date.now() + 24 * 3600e3))}"></div>
        <button class="btn" type="submit">${t('publish')}</button>
        ${S.shop.verification !== 'Verified' ? `<span class="chip warnline">${t('verify_your_shop_first')}</span>` : ''}
      </form></section>
    <section><h2>${t('requests_title')}</h2>
      ${S.requests.map((r) => `<button class="irow" type="button" data-action="open-request" data-id="${r.id}">
        <span class="row between wrap"><span class="name">${esc(r.title)} ${urgencyChip(r.urgency)} <span class="chip blue">${t('x_qty')} ${r.qty}</span></span>${statusChip(r.status === 'Open' ? 'Open for Bids' : r.status)}</span>
        <span class="small">${r.bids.length} ${t('x_bids_word')} · ${t('x_closes_word')} ${when(r.bidDeadline)}</span>
      </button>`).join('') || `<div class="card empty"><div class="big">${t('no_requests_yet')}</div>${t('x_start_from_a_low_stock_row_via_replenish_or_the_form_above')}</div>`}
    </section>
    <section class="card"><h2>${t('nearby_suppliers')}</h2>
      <div class="searchbox" style="margin-bottom:12px">${ICONS.search}<input type="search" id="supplier-search" value="${esc(S.ui.supplierQuery || '')}" placeholder="${t('ph_search_suppliers')}" aria-label="${t('aria_supplier_search')}"></div>
    
      ${nearbySuppliers.map((s) => `<button class="irow" type="button" data-action="supplier-open" data-name="${esc(s.name)}" style="text-align:left">
        <span class="row between wrap"><span><span class="name">${esc(s.name)}</span> <span class="small">· ${esc(s.area)}</span><br><span class="tiny">${s.rating ? '★ ' + s.rating + ' (' + s.ratingCount + ' reviews)' : '<span class="chip">' + t('no_ratings') + '</span>'} · ${esc(s.fulfilled)}</span></span>
        ${s.distanceKm != null ? `<span class="chip blue">${s.distanceKm} km</span>` : ''}</span></button>`).join('') || `<div class="card empty">${t('no_suppliers_match')}</div>`}
    </section>`;
  }
  function supplierFacts() {
    const seen = new Map();
    for (const r of S.requests) for (const b of r.bids) if (!seen.has(b.supplier)) seen.set(b.supplier, b);
    return [...seen.values()].map((b) => ({ name: b.supplier, area: 'Madurai area', rating: b.rating, ratingCount: b.ratingCount, fulfilled: b.fulfilled, distanceKm: bidDistanceKm(b) }));
  }
  function requestDetailHTML(r) {
    if (r.status === 'Cancelled') return `<section class="card" id="req-detail" style="margin:0"><div class="row between wrap"><h2 style="margin:0">${esc(r.title)}</h2>${statusChip(r.status)}</div>
      <div class="banner warn">${t('closed')}</div>
      <div class="row wrap"><button class="btn" type="button" data-action="request-rerun" data-id="${r.id}">${t('ask_again')}</button></div></section>`;
    if (!r.bids.length) return `<section class="card" id="req-detail" style="margin:0"><div class="row between wrap"><h2 style="margin:0">${esc(r.title)} ${urgencyChip(r.urgency)} <span class="chip blue">${t('x_qty')} ${r.qty}</span></h2>${statusChip(r.status === 'Open' ? 'Open for Bids' : r.status)}</div>
      <p class="small">${t('x_no_bids_yet')} · ${t('x_closes_word')} ${when(r.bidDeadline)}</p>
      <div class="row wrap"><button class="btn" type="button" data-action="request-rerun" data-id="${r.id}">${t('ask_again')}</button>
      <button class="btn danger" type="button" data-action="request-cancel" data-id="${r.id}">${t('close_bid')}</button></div></section>`;
    const sorters = { price: (a, b) => a.unitPaise - b.unitPaise, coverage: (a, b) => b.avail - a.avail, delivery: (a, b) => a.delivery.localeCompare(b.delivery) };
    const bids = [...r.bids].sort(sorters[S.ui.sortBids] || sorters.price).filter((b) => !S.ui.bidFullOnly || b.avail >= r.qty);
    const canPick = r.status === 'Open' || r.status === 'Closed';
    return `<section class="card" id="req-detail" style="margin:0"><div class="row between wrap"><h2 style="margin:0">${esc(r.title)} ${urgencyChip(r.urgency)} <span class="chip blue">${t('x_qty')} ${r.qty}</span></h2>${statusChip(r.status === 'Open' ? 'Open for Bids' : r.status)}</div>
    <p class="small">${t('x_closes_cap')} ${when(r.bidDeadline)} · ${esc(r.area)}</p>
    ${canPick ? `<div class="row wrap" style="margin-bottom:10px"><button class="btn small ghost" type="button" data-action="request-rerun" data-id="${r.id}">${t('ask_again')}</button><button class="btn small danger" type="button" data-action="request-close" data-id="${r.id}">${t('close_bid')}</button></div>` : ''}
    <label class="toggle-row"><input type="checkbox" data-action-change="bid-filter" ${S.ui.bidFullOnly ? 'checked' : ''}> ${t('x_full_quantity_only')}</label>
    <div class="field" style="max-width:220px"><label for="bid-sort">${t('sort_by')}</label><select id="bid-sort" data-action-change="bid-sort"><option value="price" ${S.ui.sortBids === 'price' ? 'selected' : ''}>${t('lowest_price')}</option><option value="coverage" ${S.ui.sortBids === 'coverage' ? 'selected' : ''}>${t('most_quantity')}</option><option value="delivery" ${S.ui.sortBids === 'delivery' ? 'selected' : ''}>${t('fastest_delivery')}</option></select></div>
    ${bids.map((b) => { const mg = marginOf(r, b); const short = Math.max(0, r.qty - b.avail); return `
    <div class="card" style="margin-bottom:10px">
      <div class="row between wrap"><strong>${esc(b.supplier)}</strong><span class="chip blue">Bid v${b.version}</span></div>
      <div class="small" style="margin:4px 0">${b.rating ? `★ ${b.rating} (${b.ratingCount})` : t('no_ratings')} · ${esc(b.fulfilled)}${bidDistanceKm(b) != null ? ' · ' + bidDistanceKm(b) + ' km away' : ''}</div>
      <div class="grid two">
        <div><div class="tiny">${t('requested')} / ${t('available')}</div><strong>${r.qty} / ${b.avail}</strong>${short ? ` <span class="chip warnline">${t('shortfall')} ${short}</span>` : ''}</div>
        <div><div class="tiny">${t('price_x')}</div><strong>${rs(b.unitPaise)}</strong> · total ${rs(b.unitPaise * Math.min(b.avail, r.qty))}</div>
        <div><div class="tiny">${t('delivery')}</div>${!Number.isNaN(Date.parse(b.delivery)) ? when(b.delivery) : esc(b.delivery)}</div>
        ${b.deliveryAddress ? `<div><div class="tiny">${t('delivery')} address</div>${esc(b.deliveryAddress)}</div>` : ''}
        <div><div class="tiny">${t('margin_note')}</div>${mg ? `<strong>${rs(mg.margin)}/unit</strong> (${mg.grossPct.toFixed(1)}%)` : `<span class="chip warnline">${t('no_sp')}</span>`}</div>
      </div>
      ${canPick ? `<div class="row wrap" style="margin-top:10px">
        ${short === 0 ? `<button class="btn" type="button" data-action="bid-select" data-req="${r.id}" data-bid="${b.id}" data-mode="full">${t('select_bid')}</button>` : `
        <button class="btn" type="button" data-action="bid-select" data-req="${r.id}" data-bid="${b.id}" data-mode="accept-available">${t('accept_available')} (${b.avail})</button>
        <button class="btn ghost" type="button" data-action="bid-select" data-req="${r.id}" data-bid="${b.id}" data-mode="followup">${t('follow_up')} (${short})</button>`}
      </div>` : ''}
    </div>`; }).join('')}
    ${!bids.length && r.bids.length ? `<p class="small">${t('no_bids_cover_the_full_quantity')}</p>` : ''}
    ${r.status === 'Ordered' ? `<div class="banner ok">${t('x_supplier_chosen_see_orders')}</div>` : ''}
    </section>`;
  }

  // ---------------- Supplier: open requests + bids (FR-DIS/BID-003) ----------------
  function renderRequests(el) {
    refreshSupplierRequestsLive();
    const open = S.requests.filter((r) => r.status === 'Open');
    el.innerHTML = `
    <h1>${t('requests_to_bid_on')}</h1>
    ${banner('sup-banner', 'ok', '')}
    ${open.map((r) => { const mine = r.bids.find((b) => b.supplier === myParty()); return `
    <section class="card"><div class="row between wrap"><h2 style="margin:0">${esc(r.title)} ${urgencyChip(r.urgency)} <span class="chip blue">${t('x_qty')} ${r.qty}</span></h2>
      <span class="chip blue">${t('x_closes_cap')} ${when(r.bidDeadline)}</span></div>
      <p class="small">${esc(r.area)}</p>
      ${mine ? `<div class="banner info">Your bid v${mine.version}: ${mine.avail} at ${rs(mine.unitPaise)}/unit.</div>` : ''}
      <form data-form="supplier-bid"><input type="hidden" name="requestId" value="${r.id}">
        <div class="grid two">
          <div class="field"><label>${t('quantity_you_can_supply')}</label>${stepper('avail', mine ? mine.avail : r.qty)}</div>
          <div class="field"><label for="sb-unit-${r.id}">${t('x_unit_price')}</label><input id="sb-unit-${r.id}" name="unit" type="number" min="0" step="0.01" required value="${mine ? mine.unitPaise / 100 : ''}" placeholder="e.g. 47.50"></div>
        </div>
        <div class="field"><label for="sb-del-${r.id}">${t('x_expected_delivery_date_time')}</label><input id="sb-del-${r.id}" name="delivery" type="datetime-local" required value="${mine && mine.delivery && !Number.isNaN(Date.parse(mine.delivery)) ? dtLocalValue(new Date(mine.delivery)) : ''}"></div>
        <p class="tiny">${t('delivery')} address comes from the retailer and shows on every order.</p>
        <div class="row wrap"><button class="btn" type="submit">${mine ? 'Update bid' : 'Send bid'}</button>
        ${mine ? `<button class="btn danger" type="button" data-action="bid-withdraw" data-req="${r.id}" data-bid="${mine.id}">${t('withdraw')}</button>` : ''}</div>
      </form></section>`; }).join('') || `<div class="card empty"><div class="big">${t('nothing_open_near_you')}</div></div>`}`;
  }

  // ---------------- Orders / delivery / payments / reviews ----------------
  const CANCEL_REASONS_SUPPLIER = ['Out of stock', 'Vehicle / delivery issue', 'Price changed by market', 'Duplicate order', 'Other (note below)'];
  const CANCEL_REASONS_RETAILER = ['Ordered by mistake', 'Supplier too slow', 'Found elsewhere', 'Shop closed today', 'Other (note below)'];
  function renderOrders(el) {
    refreshOrdersLive();
    const mine = S.role === 'Supplier' ? S.orders.filter((o) => o.supplier === myParty() || (S.shopId && o.supplierShopId === S.shopId)) : S.role === 'Staff' ? [] : S.orders;
    const sel = S.ui.selectedOrder ? S.orders.find((o) => o.id === S.ui.selectedOrder) : null;
    el.innerHTML = `
    <h1>${t('orders_title')}</h1>
    <p class="lede">${S.role === 'Staff' ? (S.lang === 'ta' ? 'பணியாளர்களுக்கு அணுகல் இல்லை.' : 'No access for staff.') : (S.lang === 'ta' ? 'உங்கள் ஆர்டர்கள் மட்டும்.' : 'Your orders only.')}</p>
    ${banner('ord-banner', 'ok', '')}
    ${mine.map((o) => { const out = outstanding(o); const cp = currentPayable(o); const ackOut = cp - ackTotal(o); return `
    <button class="irow" type="button" data-action="open-order" data-id="${o.id}">
      <span class="row between wrap"><span class="name">${o.id} · ${esc(byName(o.variantId))}</span>${statusChip(o.status)}</span>
      <span class="small">${esc(S.role === 'Supplier' ? o.retailer : o.supplier)} · ${o.committed} ${t('x_ordered')} · ${o.receivedCum} ${t('x_received_word')}${out ? ` · <strong>${out} ${t('x_outstanding_word')}</strong>` : ''} · ${rs(o.unitPaise)}/${t('x_per_unit')} · ${t('x_payable_word')} ${rs(cp)}${ackOut > 0 ? ` · <strong>${rs(ackOut)} ${t('x_outstanding_word')}</strong>` : ackOut < 0 ? ` · <strong>${rs(-ackOut)} ${t('x_credit')}</strong>` : ''}</span>
    </button>`; }).join('') || (S.role === 'Staff' ? `<div class="card empty"><div class="big">${t('no_order_access')}</div>${t('ask_the_owner')}</div>` : `<div class="card empty"><div class="big">${t('no_orders_yet')}</div>${t('pick_a_bid_in_buy')}</div>`)}`;
  }
  const HIST_WORD = { 'Pending Supplier Acceptance': 'Pending', Accepted: 'Accepted', Dispatched: 'Sent', 'Partially Received': 'Part', 'Received in Full': 'Received', 'Rejected by Supplier': 'Rejected', 'Cancelled by Supplier': 'Cancelled', 'Cancelled by Retailer': 'Cancelled', Closed: 'Closed', 'Closed (remainder cancelled)': 'Closed' };
  function histlineHTML(o) {
    const nodes = [];
    for (const x of o.timeline) {
      const w = HIST_WORD[x.to] || String(x.to).split(' ')[0];
      if (nodes.length && nodes[nodes.length - 1].word === w) nodes[nodes.length - 1].at = x.at;
      else nodes.push({ word: w, at: x.at });
    }
    return `<div class="histline" role="list" aria-label="${t('aria_order_history')}">${nodes.map((n, i) => `<div class="hist-node ${i < nodes.length - 1 ? 'done' : ''}" role="listitem"><span class="hist-dot"></span><div class="hist-word">${esc(n.word)}</div><div class="hist-when">${when(n.at)}</div></div>`).join('')}</div>`;
  }
  function orderDetailHTML(o) {
    const isSupplier = S.role === 'Supplier';
    const counterparty = isSupplier ? o.retailer : o.supplier;
    const cp = currentPayable(o); const ack = ackTotal(o); const unack = recordedUnack(o); const ackOut = cp - ack;
    const shared = ['Accepted', 'Dispatched', 'Partially Received', 'Received in Full'].includes(o.status) || o.receivedCum > 0;
    const loadLeft = Math.max(0, o.dispatchedCum - o.receivedCum);
    return `<section class="card" id="order-detail" style="margin:0"><div class="row between wrap"><h2 style="margin:0">${o.id} · ${esc(byName(o.variantId))}</h2>${statusChip(o.status)}</div>
    <p class="small"><strong>${esc(counterparty)}</strong> · ${o.committed} × ${rs(o.unitPaise)} · ${when(o.createdAt)}</p>
    <div class="grid two" style="margin:10px 0">
      <div><div class="tiny">${t('x_ordered_sent_received')}</div><strong>${o.committed} → ${o.dispatchedCum} → ${o.receivedCum}</strong> <span class="chip ${outstanding(o) ? 'warnline' : 'ok'}">${outstanding(o)} ${t('x_left')}</span>
      <div class="qtybar ${outstanding(o) ? 'warn' : ''}"><i style="width:${o.committed ? (o.receivedCum / o.committed) * 100 : 0}%"></i></div></div>
      <div><div class="tiny">${t('delivery_address')}</div>${isSupplier ? `<strong>${esc(o.deliveryAddress || S.shop.address)}</strong>` : shared ? `<strong>${esc(o.deliveryAddress || S.shop.address)}</strong>` : `<span class="small">${t('area_only_until_supplier_accepts')}</span>`}</div>
    </div>
    <dl class="kv">
      <dt>${t('delivery_person')}</dt><dd>${esc(o.deliveryPerson || '—')}</dd>
      <dt>${t('vehicle_no')}</dt><dd>${esc(o.vehicleNo || '—')}</dd>
      <dt>${t('contact')}</dt><dd>${esc(o.contact || '—')}</dd>
    </dl>
    <h3>${t('history')}</h3>
    ${histlineHTML(o)}
    ${isSupplier && o.status === 'Pending Supplier Acceptance' ? `
    <hr class="divider"><h3>${t('x_accept_this_order')}</h3>
    <div class="row wrap">
      <button class="btn" type="button" data-action="order-accept" data-id="${o.id}">${t('accept_order')}</button>      <form data-form="order-reject" class="row wrap" style="align-items:end"><input type="hidden" name="orderId" value="${o.id}">
        <div class="field" style="margin:0"><label for="rj-${o.id}">${t('reject_reason')}</label><select id="rj-${o.id}" name="reason"><option>${t('cannot_meet_delivery_time')}</option><option>${t('stock_issue')}</option><option>${t('other')}</option></select></div>
        <button class="btn danger" type="submit">${t('reject')}</button></form>
    </div>` : ''}
    ${isSupplier && (o.status === 'Accepted' || o.status === 'Partially Received') ? `
    <hr class="divider"><h3>${t('send_goods')}</h3>
    <form data-form="order-dispatch"><input type="hidden" name="orderId" value="${o.id}">
      <div class="grid two"><div class="field"><label>${t('x_load_quantity')} (≤ ${outstanding(o)} ${t('x_outstanding_word')})</label>${stepper('qty', Math.min(10, outstanding(o)))}</div>
      <div class="field"><label for="dp-${o.id}">${t('delay_note_optional')}</label><input id="dp-${o.id}" name="delay" placeholder="${t('ph_e_g_vehicle_at_4_pm')}"></div></div>
      <div class="field"><label for="dpp-${o.id}">${t('delivery_person')}</label><select id="dpp-${o.id}" name="deliveryPerson">
        <option value="">${t('x_choose_delivery_person')}</option>
        ${(S.deliveryPersons || []).map((d) => `<option value="${esc(d.name)}" ${o.deliveryPerson === d.name ? 'selected' : ''}>${esc(d.name)} · ${esc(d.mobile)} · ${esc(d.vehicleNo)}</option>`).join('')}
      </select></div>
      <button class="btn" type="submit">${t('dispatch')}</button></form>` : ''}
    ${isSupplier && ['Accepted', 'Dispatched', 'Partially Received'].includes(o.status) ? `
    <hr class="divider"><h3>${t('cancel_this_order')}</h3>
    <form data-form="order-supplier-cancel"><input type="hidden" name="orderId" value="${o.id}">
      <div class="field"><label for="sc-${o.id}">${t('reason_required')}</label><select id="sc-${o.id}" name="reason" required><option value="">${t('x_choose_a_reason')}</option>${CANCEL_REASONS_SUPPLIER.map((r) => `<option>${r}</option>`).join('')}</select></div>
      <button class="btn danger" type="submit">${t('cancel_order')}</button></form>` : ''}
    ${!isSupplier && ['Pending Supplier Acceptance', 'Accepted', 'Dispatched', 'Partially Received'].includes(o.status) ? `
    <hr class="divider"><h3>${t('x_goods_received')}</h3>
    ${loadLeft > 0 || outstanding(o) > 0 ? `
    <form data-form="receipt-confirm"><input type="hidden" name="orderId" value="${o.id}">
      <div class="row wrap" style="margin-bottom:10px">
        <button class="btn" type="button" data-action="receipt-full" data-id="${o.id}">${t('receipt_full')} (${loadLeft || o.dispatchedCum} on load)</button>
      </div>
      <div class="field"><label>${t('x_or_partial_actual_quantity_received_for_this_load')}</label>${stepper('qty', Math.min(loadLeft || outstanding(o), 60))}</div>
      <label class="toggle-row"><input type="checkbox" name="extra"> ${t('x_extra_quantity')}</label>
      <button class="btn ghost" type="submit">${t('receipt_partial')} → add to stock</button>
    </form>` : `<p class="small">${t('nothing_outstanding_on_this_order')}</p>`}
    <hr class="divider"><h3>${t('cancel_adjust_remainder')}</h3>
    <div class="grid two">
      <form data-form="order-retailer-cancel"><input type="hidden" name="orderId" value="${o.id}">
        <div class="field"><label for="rc-${o.id}">${t('cancel_reason')}</label><select id="rc-${o.id}" name="reason">${CANCEL_REASONS_RETAILER.map((r) => `<option>${r}</option>`).join('')}</select></div>
        <button class="btn danger" type="submit">Cancel ${o.receivedCum ? 'remaining' : 'order'}</button></form>
      ${outstanding(o) > 0 ? `<form data-form="order-remainder"><input type="hidden" name="orderId" value="${o.id}">
        <div class="field"><label>${t('x_receiving_no_more_adjust_remainder_by')}</label>${stepper('qty', outstanding(o))}</div>
        <button class="btn ghost" type="submit">${t('reduce_order')}</button></form>` : ''}
    </div>` : ''}
    ${o.discrepancies.map((d) => `<section class="issue-box"><h3>Issue ${d.id} · ${esc(d.type)} ×${d.qty} <span class="chip ${d.status === 'Resolved' ? 'ok' : 'warnline'}">${esc(d.status)}</span></h3>
      <p class="small">${esc(d.comment)} · ${t('x_expected')} ${d.expected}, ${t('x_good_received')} ${d.received}${d.photos ? ` · ${d.photos} ${t('x_photos_attached_n')}` : ''} · ${t('x_reported')} ${ago(d.at)}</p>
      <ul class="timeline">${d.thread.map((x) => `<li><span class="small">${esc(x.text)}</span><br><span class="tiny">${esc(x.by)} · ${when(x.at)}</span></li>`).join('')}</ul>
      ${d.status !== 'Resolved' ? `<form data-form="discrepancy-respond" class="row wrap"><input type="hidden" name="orderId" value="${o.id}"><input type="hidden" name="discId" value="${d.id}">
        <input name="text" required placeholder="${isSupplier ? 'Your response…' : 'Agree a remedy…'}" style="flex:1;min-width:200px" aria-label="${t('aria_message')}">
        <button class="btn small" type="submit" name="mode" value="respond">${t('reply')}</button>
        <button class="btn small ghost" type="submit" name="mode" value="resolve">${t('reply_resolve')}</button></form>
        ` : ''}</section>`).join('')}
    ${!isSupplier && ['Dispatched', 'Partially Received', 'Received in Full'].includes(o.status) ? `
    <details class="report-box" id="report-box-${o.id}" ${S.ui.reportOpen && S.ui.reportOpen[o.id] ? 'open' : ''}>
      <summary>${t('report_issue')}</summary>
    <form data-form="discrepancy-report"><input type="hidden" name="orderId" value="${o.id}">
      <div class="grid two">
        <div class="field"><label for="di-${o.id}">${t('type')}</label><select id="di-${o.id}" name="dtype">${['Missing', 'Damaged', 'Incorrect product'].map((tp) => `<option ${S.ui.discType && S.ui.discType[o.id] === tp ? 'selected' : ''}>${tp}</option>`).join('')}</select></div>
        <div class="field"><label>${t('quantity_affected')}</label>${stepper('qty', 1)}</div></div>
      <div class="field"><label for="dc-${o.id}">${t('x_what_happened')}</label><textarea id="dc-${o.id}" name="comment" required placeholder="${t('ph_expected_vs_good_quantity_received')}"></textarea></div>
      <div class="field"><label for="dph-${o.id}">${t('photos_optional')}</label><input id="dph-${o.id}" name="photos" type="file" accept="image/*" multiple>
      <button class="btn small ghost" type="button" data-action="native-photo" data-target="disc" data-order="${o.id}" style="margin-top:8px">${t('take_photo')}</button>
      <div id="disc-preview-${o.id}">${S.ui.discPhoto && S.ui.discPhoto[o.id] ? `<img alt="Captured discrepancy photo" style="max-width:100%;border-radius:6px;border:1px solid var(--line);margin-top:8px" src="${S.ui.discPhoto[o.id]}">` : ''}</div></div>
      <button class="btn ghost" type="submit">${t('report_discrepancy')}</button></form></details>` : ''}
    <hr class="divider"><h3>${t('payments')}</h3>
    <dl class="kv">
      <dt>${t('order_amount')}</dt><dd>${rs(o.basisPaise)}</dd>
      ${o.adjustments.map((a) => `<dt>${t('adjustment')}</dt><dd>${rs(a.deltaPaise)} · ${esc(a.reason)} <span class="tiny">${when(a.at)}</span></dd>`).join('')}
      <dt>${t('now_payable')}</dt><dd><strong>${rs(cp)}</strong></dd>
      <dt>${t('outstanding')}</dt><dd><strong>${ackOut > 0 ? rs(ackOut) : ackOut < 0 ? rs(-ackOut) + t('x_extra_paid') : t('x_settled_zero')}</strong></dd>
      <dt>${t('recorded_unack')}</dt><dd>${rs(unack)}</dd>
    </dl>
    <div id="pay-body-${o.id}">${paymentsHTML(o)}</div>
    <hr class="divider"><h3>${t('statement')}</h3>
    <div class="scrollx"><table class="data"><thead><tr><th>${t('when')}</th><th>${t('detail')}</th><th class="num">${t('amount')}</th><th class="num">${t('outstanding_after')}</th></tr></thead><tbody>
      <tr><td>${when(o.createdAt)}</td><td>${t('payable_basis')}</td><td class="num mono">${rs(o.basisPaise)}</td><td class="num mono">${rs(o.basisPaise)}</td></tr>
      ${o.adjustments.map((a) => `<tr><td>${when(a.at)}</td><td>${t('adjustment')} · ${esc(a.reason)}</td><td class="num mono">${rs(a.deltaPaise)}</td><td class="num mono">—</td></tr>`).join('')}
      ${o.payments.map((p) => { const ackBy = o.payments.filter((q) => q.status === 'Acknowledged' && q.at <= p.at).reduce((s, q) => s + q.amountPaise, 0); const after = Math.max(0, cp - ackBy); return `<tr><td>${when(p.at)}</td><td>${p.mode} · ${p.status} · reported by ${esc(p.recordedBy)}${p.ref ? '<br><span class="tiny">' + esc(p.ref) + '</span>' : ''}${p.disputeReason ? '<br><span class="tiny">Dispute: ' + esc(p.disputeReason) + '</span>' : ''}</td><td class="num mono">${rs(p.amountPaise)}</td><td class="num mono">${p.status === 'Acknowledged' ? rs(after) : rs(cp - ackTotal(o)) + ' pending'}</td></tr>`; }).join('')}
    </tbody></table></div>
    <p class="tiny">${t('x_payments_are_recorded_here_transfer_happens_outside')}</p>
    ${o.receivedCum > 0 && !o.review ? `
    <hr class="divider"><h3>${t('review_this_transaction')}</h3>
    <form data-form="review-submit"><input type="hidden" name="orderId" value="${o.id}">
      ${(isSupplier ? ['Timely payment', 'Communication', 'Order reliability'] : ['Product quality', 'Fulfilment accuracy', 'Delivery timeliness', 'Communication']).map((label, i) => `<div class="field"><span id="rv-${o.id}-${i}" style="font-weight:700;font-size:13px;display:block;margin-bottom:4px">${label}</span>
        <span class="stars" role="radiogroup" aria-labelledby="rv-${o.id}-${i}">${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="star ${n <= 4 ? 'on' : ''}" data-action="star-rate" data-target="r${i}" data-value="${n}" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}</span>
        <input type="hidden" name="r${i}" value="4"></div>`).join('')}
      <div class="field"><label for="rvc-${o.id}">${t('comment_optional')}</label><input id="rvc-${o.id}" name="comment" placeholder="${t('ph_what_was_good_or_poor')}"></div>
      <button class="btn ghost" type="submit">${t('publish_review')}</button>
    </form>` : ''}
    ${o.review ? `<div class="banner ok" style="margin-top:12px">Review published (★${o.review.overall}).</div>` : ''}
    </section>`;
  }
  function paymentsHTML(o) {
    const mine = myParty();
    return `<p class="tiny">${t('x_recorded_is_not_settled_waits_for_the_other_side_to_confirm')}</p>
    ${o.payments.length ? `<div class="scrollx"><table class="data"><thead><tr><th>${t('payment')}</th><th class="num">${t('amount')}</th><th>${t('status')}</th><th></th></tr></thead><tbody>
    ${o.payments.map((p) => `<tr><td>${p.mode} <span class="tiny">• reported by ${esc(p.recordedBy)} · ${ago(p.at)}${p.ref ? '<br>' + esc(p.ref) : ''}</span></td><td class="num mono">${rs(p.amountPaise)}</td>
      <td><span class="chip ${p.status === 'Acknowledged' ? 'ok' : p.status === 'Disputed' ? 'out' : 'warnline'}">${p.status}</span>${p.disputeReason ? '<br><span class="tiny">' + esc(p.disputeReason) + '</span>' : ''}</td>
      <td>${p.status === 'Recorded' && p.recordedBy !== mine ? `<span class="row wrap"><button class="btn small" type="button" data-action="payment-ack" data-order="${o.id}" data-pay="${p.id}">${t('acknowledge')}</button>        <button class="btn small danger" type="button" data-action="payment-dispute-open" data-order="${o.id}" data-pay="${p.id}">${t('dispute')}</button></span>` : '<span class="tiny">—</span>'}</td></tr>`).join('')}
    </tbody></table></div><div id="dispute-box-${o.id}"></div>` : `<p class="small">${t('no_payments_yet')}</p>`}
    <form data-form="payment-record" style="margin-top:10px"><input type="hidden" name="orderId" value="${o.id}">
      <div class="grid two">
        <div class="field"><label for="pa-${o.id}">${t('amount')} (₹)</label><input id="pa-${o.id}" name="amount" type="number" min="1" step="1" required placeholder="${t('ph_split_payments_welcome')}"></div>
        <div class="field"><label for="pm-${o.id}">${t('mode')}</label><select id="pm-${o.id}" name="mode"><option>${t('cash')}</option><option>UPI</option><option>${t('other')}</option></select></div>
      </div>
      <div class="field"><label for="pr-${o.id}">${t('reference_note_optional')}</label><input id="pr-${o.id}" name="ref" placeholder="${t('ph_upi_ref_bill_no_free_text_in_mvp_not_gateway_verified')}"></div>
      <button class="btn" type="submit">${t('record_payment')}</button></form>`;
  }

  // ---------------- Staff (FR-LOC) ----------------
  function renderStaff(el) {
    refreshVariantsLive();
    const q = S.ui.staffQuery || '';
    const hits = matchingVariants(q);
    const canSeeQty = S.staffPerms.stock_view;
    el.innerHTML = `
    <h1>${t('staff_title')}</h1>
    <p class="lede">${t('find_where_things_are_kept')}</p>
    ${banner('staff-banner', 'ok', '')}
    <div class="searchbox" style="margin-bottom:12px">${ICONS.search}<input type="search" id="staff-search" value="${esc(q)}" placeholder="${t('where_q')}" aria-label="${t('aria_staff_search')}"></div>
    <div id="staff-results">${hits.map((v) => `<div class="card">
      <div class="row between wrap"><strong>${esc(vname(v))}</strong>${canSeeQty ? flagChip(v) : `<span class="chip">${t('qty_hidden')}</span>`}</div>
      <dl class="kv" style="margin-top:8px"><dt>${t('shelf_x')}</dt><dd><strong>${esc(v.shelf)}</strong></dd>
      ${canSeeQty ? `<dt>${t('in_stock')}</dt><dd>${v.qty}</dd>` : ``}
      </dl>
    </div>`).join('') || `<div class="card empty"><div class="big">${t('not_found')}</div>${t('try_another_name')}</div>`}</div>`;
    const input = el.querySelector('#staff-search');
    let staffLiveTimer = null;
    input.addEventListener('input', () => {
      S.ui.staffQuery = input.value; save(); renderStaffKeepFocus(el, input.value);
      if (!API.live) return;
      clearTimeout(staffLiveTimer);
      staffLiveTimer = setTimeout(async () => {
        try {
          const shopId = await ensureShopId();
          if (!shopId) return;
          const data = await API.post('/staff/search', { shopId, query: input.value }, uid('idem'));
          const box = el.querySelector('#staff-results');
          if (!box) return;
          box.innerHTML = (data.results || []).map((r) => {
            const v = variant(r.variantId);
            const name = r.name || (v && v.name) || r.variantId;
            const shelf = r.shelf || (v && v.shelf) || '—';
            return `<div class="card"><div class="row between wrap"><strong>${esc(name)}</strong>${r.qty == null ? `<span class="chip">${t('qty_hidden')}</span>` : ''}</div><dl class="kv" style="margin-top:8px"><dt>${t('shelf_x')}</dt><dd><strong>${esc(shelf)}</strong></dd>${r.qty == null ? '' : `<dt>${t('in_stock')}</dt><dd>${r.qty}</dd>`}</dl></div>`;
          }).join('') || `<div class="card empty"><div class="big">${t('not_found')}</div>${t('try_another_name')}</div>`;
        } catch (_e) { /* local results already shown */ }
      }, 400);
    });
  }
  function renderStaffKeepFocus(el, q) { renderStaff(el); const s = el.querySelector('#staff-search'); if (s) { s.focus(); s.setSelectionRange(q.length, q.length); } }

  // ---------------- Profile: separate per role (retailer / supplier / staff) ----------------
  function myProfileName() {
    if (S.role === 'Supplier') return S.supplier.name;
    if (S.role === 'Staff') { const m = staffMember(); return m.name; }
    return S.shop.name;
  }
  function staffMember() {
    const digits = (s) => String(s || '').replace(/\D/g, '').slice(-10);
    const mine = S.meMobile && S.memberships.find((x) => digits(x.mobile) && digits(x.mobile) === digits(S.meMobile));
    return mine || S.memberships.find((x) => x.status === 'Active') || S.memberships[0] || { name: 'Staff', mobile: '—', perms: 'Shelf search only', status: 'Active' };
  }
  function statusLineHTML() {
    return `<span class="vchip ${S.shop.verification === 'Verified' ? 'verified' : 'pending'}">${esc(S.shop.verification)}</span>
        <span class="tiny">${S.shop.verification === 'Verified' ? 'Verified automatically' + (S.shop.verificationMethod ? ' via ' + esc(S.shop.verificationMethod) : '') + '.' : 'Flagged — fix details to continue.'}${(S.shop.verificationReasons || []).length && S.shop.verification !== 'Verified' ? '<br>Flag reasons: ' + esc(S.shop.verificationReasons.map((r) => FLAG_REASON_LABELS[r] || r).join('; ')) : ''}</span>`;
  }
  function permissionsCardHTML() {
    return `<section class="card"><h2>${t('permissions')}</h2>
      ${S.role === 'Staff' ? '' : `<div class="row between" style="padding:8px 0;border-bottom:1px solid var(--line)"><span><strong>${t('location')}</strong></span>
        <button type="button" class="btn small ${S.consents.location ? '' : 'ghost'}" data-action="consent-toggle" data-key="location" aria-pressed="${S.consents.location}">${S.consents.location ? 'Allow' : 'Deny'}</button></div>`}
      <div class="row between" style="padding:8px 0;border-bottom:1px solid var(--line)"><span><strong>${t('microphone')}</strong></span>
        <button type="button" class="btn small ${S.consents.mic ? '' : 'ghost'}" data-action="consent-toggle" data-key="mic" aria-pressed="${S.consents.mic}">${S.consents.mic ? 'Allow' : 'Deny'}</button></div>
      ${API.live && API.auth && API.auth.isSignedIn() ? `<div class="row between" style="padding:8px 0;border-bottom:1px solid var(--line)"><span><strong>${t('signed_in')}</strong></span>
        <button type="button" class="btn small ghost" data-action="sign-out">${t('sign_out')}</button></div>` : ''}
      <hr class="divider">
      <div class="row between wrap"><span class="small">${t('x_waiting_to_sync')} <strong>${S.syncQueue.length}</strong></span>
        <span class="row wrap"><button class="btn small ghost" type="button" data-action="sync-now">${t('sync_now')}</button>
        <button class="btn small danger" type="button" data-action="reset-demo">${t('reset_demo')}</button></span></div>
    </section>`;
  }
  function renderProfile(el) {
    if (S.role === 'Supplier') return renderSupplierProfile(el);
    if (S.role === 'Staff') return renderStaffProfile(el);
    return renderRetailerProfile(el);
  }
  function renderSupplierProfile(el) {
    el.innerHTML = `
    <h1>${t('supplier_profile')}</h1>
    ${banner('more-banner', 'ok', '')}
    <section class="card"><div class="row wrap profile-head" style="gap:14px;align-items:center">
      <div class="profile-photo-big">${esc(String(S.supplier.name || 'S').charAt(0))}</div>
      <span><strong style="font-size:19px">${esc(S.supplier.name)}</strong><br>
      <span class="vchip ${S.shop.verification === 'Verified' ? 'verified' : 'pending'}">${esc(S.shop.verification)}</span>
      <span class="small">Supplier · ${esc(S.shop.category)}</span></span>
      <button type="button" class="edit-btn" data-action="profile-edit-open" aria-label="${t('aria_edit_profile')}" title="${t('aria_edit_profile')}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1F74BA" stroke-width="2" aria-hidden="true"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/></svg></button></div>
      <dl class="kv" style="margin-top:12px">
        <dt>${t('business_name')}</dt><dd><strong>${esc(S.supplier.name)}</strong></dd>
        <dt>${t('gstin')}</dt><dd>${esc(S.shop.gstin || t('x_not_provided'))}</dd>
        <dt>${t('category')}</dt><dd>${esc(S.shop.category)}</dd>
        <dt>${t('location')}</dt><dd>${esc(S.shop.address)}</dd>
        <dt>${t('phone')}</dt><dd>${esc(S.shop.phone)} · ${esc(S.shop.owner)}</dd>
        <dt>${t('service_area')}</dt><dd>${esc(String(S.supplier.areaText).replace(/\s*within\s*\d+(?:\.\d+)?\s*km\s*$/i, '').trim() || 'Madurai')} · within ${S.supplier.radiusKm} km</dd>
        <dt>${t('status')}</dt><dd>${statusLineHTML()}</dd>
      </dl>
    </section>
    ${permissionsCardHTML()}`;
  }
  function renderStaffProfile(el) {
    const m = staffMember();
    el.innerHTML = `
    <h1>${t('my_profile')}</h1>
    ${banner('more-banner', 'ok', '')}
    <section class="card"><div class="row wrap profile-head" style="gap:14px;align-items:center">
      <div class="profile-photo-big">${esc(String(m.name || 'S').charAt(0))}</div>
      <span><strong style="font-size:19px">${esc(m.name)}</strong><br>
      <span class="chip ${m.status === 'Active' ? 'ok' : ''}">${esc(m.status)}</span>
      <span class="small">${t('staff')} · ${esc(S.shop.category)}</span></span></div>
      <dl class="kv" style="margin-top:12px">
        <dt>${t('name')}</dt><dd><strong>${esc(m.name)}</strong></dd>
        <dt>${t('mobile')}</dt><dd>${esc(m.mobile)}</dd>
        <dt>${t('shop')}</dt><dd>${esc(S.shop.name)}</dd>
        <dt>${t('shop_category')}</dt><dd>${esc(S.shop.category)}</dd>
        <dt>${t('location')}</dt><dd>${esc(S.shop.address)}</dd>
        <dt>${t('permission')}</dt><dd>${esc(m.perms)}</dd>
        <dt>${t('status')}</dt><dd><span class="chip ${m.status === 'Active' ? 'ok' : ''}">${esc(m.status)}</span> <span class="tiny">Works at ${esc(S.shop.name)}</span></dd>
      </dl>
    </section>
    <section class="card"><h2>${t('shop_staff')}</h2>
      ${S.memberships.map((x) => `<div class="row between wrap" style="padding:7px 0;border-bottom:1px solid var(--line)"><span><strong>${esc(x.name)}</strong> <span class="small">${esc(x.mobile)}</span><br><span class="tiny">${esc(x.perms)}</span></span><span class="chip ${x.status === 'Active' ? 'ok' : ''}">${esc(x.status)}</span></div>`).join('')}
    </section>
    ${permissionsCardHTML()}`;
  }
  function renderRetailerProfile(el) {
    const cfg = API.config || {};
    const photo = shopPhoto();
    el.innerHTML = `
    <h1>${t('profile')}</h1>
    ${banner('more-banner', 'ok', '')}
    <section class="card"><div class="row wrap profile-head" style="gap:14px;align-items:center">
      <div class="profile-photo-big">${photo ? `<img alt="Shop photo" src="${photo}">` : esc(String(S.shop.name || 'K').charAt(0))}</div>
      <span><strong style="font-size:19px">${esc(S.shop.name)}</strong><br>
      <span class="vchip ${S.shop.verification === 'Verified' ? 'verified' : 'pending'}">${esc(S.shop.verification)}</span>
      <span class="small">${esc(S.role)} · ${esc(S.shop.category)}</span></span>
      <button type="button" class="edit-btn" data-action="profile-edit-open" aria-label="${t('aria_edit_profile')}" title="${t('aria_edit_profile')}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1F74BA" stroke-width="2" aria-hidden="true"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/></svg></button></div>
      <dl class="kv" style="margin-top:12px">
        <dt>${t('shop_name')}</dt><dd><strong>${esc(S.shop.name)}</strong></dd>
        <dt>${t('gstin')}</dt><dd>${esc(S.shop.gstin || t('x_not_provided'))}</dd>
        <dt>${t('category')}</dt><dd>${esc(S.shop.category)}</dd>
        <dt>${t('location')}</dt><dd>${esc(S.shop.address)}</dd>
        <dt>${t('phone')}</dt><dd>${esc(S.shop.phone)} · ${esc(S.shop.owner)}</dd>
        ${S.role === 'Supplier'
          ? `<dt>${t('delivery_persons')}</dt><dd>${(S.deliveryPersons || []).length ? S.deliveryPersons.map((d) => esc(d.name)).join(', ') : t('x_none_yet')}</dd>`
          : `<dt>${t('staff')}</dt><dd>${S.memberships.length ? S.memberships.map((m) => esc(m.name)).join(', ') : t('no_staff_yet')}</dd>`}
        <dt>${t('status')}</dt><dd><span class="vchip ${S.shop.verification === 'Verified' ? 'verified' : 'pending'}">${esc(S.shop.verification)}</span>
        <span class="tiny">${S.shop.verification === 'Verified' ? 'Verified automatically' + (S.shop.verificationMethod ? ' via ' + esc(S.shop.verificationMethod) : '') + '.' : 'Flagged — fix details to continue.'}${(S.shop.verificationReasons || []).length && S.shop.verification !== 'Verified' ? '<br>Flag reasons: ' + esc(S.shop.verificationReasons.map((r) => FLAG_REASON_LABELS[r] || r).join('; ')) : ''}</span></dd>
      </dl>
    </section>
    ${S.role === 'Supplier' ? `
    <section class="card"><h2>${t('delivery_persons')}</h2>
      ${(S.deliveryPersons || []).map((d) => `<div class="row between wrap" style="padding:7px 0;border-bottom:1px solid var(--line)"><span><strong>${esc(d.name)}</strong> <span class="small">${esc(d.mobile)}</span><br><span class="tiny">${esc(d.vehicleNo)}</span></span></div>`).join('') || `<p class="small">${t('no_delivery_persons_yet')}</p>`}
      <form data-form="delivery-person-add" class="row wrap" style="margin-top:10px;align-items:end">
        <div class="field" style="margin:0;flex:1;min-width:140px"><label for="dp-name">${t('name')}</label><input id="dp-name" name="name" required placeholder="${t('ph_delivery_person_name')}"></div>
        <div class="field" style="margin:0;flex:1;min-width:140px"><label for="dp-mobile">${t('mobile_number')}</label><input id="dp-mobile" name="mobile" type="tel" required placeholder="+91 …"></div>
        <div class="field" style="margin:0;flex:1;min-width:140px"><label for="dp-vehicle">${t('vehicle_number')}</label><input id="dp-vehicle" name="vehicleNo" required placeholder="TN 59 AB 4821"></div>
        <button class="btn" type="submit">${t('add_delivery_person')}</button></form>
      <p class="tiny">${t('x_pick_a_delivery_person_from_this_list_when_dispatching_an_order')}</p>
    </section>` : `
    <section class="card"><h2>${t('shop_staff')}</h2>
      ${S.memberships.map((m) => `<div class="row between wrap" style="padding:7px 0;border-bottom:1px solid var(--line)"><span><strong>${esc(m.name)}</strong> <span class="small">${esc(m.mobile)}</span><br><span class="tiny">${esc(m.perms)}</span></span><span class="chip ${m.status === 'Active' ? 'ok' : ''}">${esc(m.status)}</span></div>`).join('') || `<p class="small">${t('no_staff_yet')}</p>`}
      <form data-form="membership-invite" class="row wrap" style="margin-top:10px;align-items:end">
        <div class="field" style="margin:0;flex:1;min-width:160px"><label for="mi-mobile">${t('invite_by_mobile')}</label><input id="mi-mobile" name="mobile" type="tel" required placeholder="+91 …"></div>
        <div class="field" style="margin:0;flex:1;min-width:160px"><label for="mi-perm">${t('permissions')}</label><select id="mi-perm" name="perms"><option>${t('shelf_search_only')}</option><option>${t('stock')} view · Shelf search</option><option>${t('stock')} view · Stock help · Shelf search</option></select></div>
        <button class="btn" type="submit">${t('invite_staff')}</button></form>
      <p class="tiny">${t('staff_cannot_see_payments')}</p>
    </section>`}
    ${S.role === 'Staff' ? `
    <section class="card"><h2>${t('your_permissions')}</h2>
      ${[['stock_view', 'See stock quantities'], ['stock_edit', 'Help with stock entry'], ['location_edit', 'Edit shelf locations']].map(([k, label]) => `
      <label class="toggle-row"><input type="checkbox" name="staffperm" value="${k}" ${S.staffPerms[k] ? 'checked' : ''}> ${label} <span class="tiny">(${k})</span></label>`).join('')}
      <p class="tiny">${t('payments_are_never_shown_to_staff')}</p>
    </section>` : ''}
    ${permissionsCardHTML()}`;
  }

  // ---------------- Router / chrome ----------------
  const VIEWS = ['onboarding', 'home', 'inventory', 'sell', 'procure', 'requests', 'orders', 'staff', 'profile'];
  const RENDER = { onboarding: renderOnboarding, home: renderHome, inventory: renderInventory, sell: renderSell, procure: renderProcure, requests: renderRequests, orders: renderOrders, staff: renderStaff, profile: renderProfile };
  function navItems() {
    if (S.role === 'Supplier') return [['home', t('nav_home'), ICONS.home], ['requests', t('nav_requests'), ICONS.cart], ['orders', t('nav_orders'), ICONS.list]];
    if (S.role === 'Staff') return [['home', t('nav_home'), ICONS.home], ['staff', t('nav_search'), ICONS.search], ['sell', t('nav_sell'), ICONS.mic]];
    return [['home', t('nav_home'), ICONS.home], ['inventory', t('nav_inventory'), ICONS.box], ['sell', t('nav_sell'), ICONS.mic], ['procure', t('nav_procure'), ICONS.cart], ['orders', t('nav_orders'), ICONS.list]];
  }
  function renderChrome() {
    document.documentElement.lang = S.lang === 'ta' ? 'ta' : 'en';
    document.getElementById('app-sub').textContent = t('app_sub');
    const pill = document.getElementById('conn-pill');
    pill.textContent = API.live ? t('live_aws') : t('demo_data');
    pill.classList.toggle('live', API.live);
    const langCode = document.getElementById('lang-code');
    if (langCode) langCode.textContent = S.lang === 'ta' ? 'த' : 'EN';
    const drn = document.getElementById('demo-role-note');
    if (drn) { drn.textContent = t('x_demo_role_preview'); drn.hidden = API.live; }
    // Live sessions must never desync UI role from the signed-in account:
    // the demo role picker is an offline-preview affordance only.
    const seg = document.getElementById('role-seg');
    if (seg) seg.hidden = API.live;
    const lb = document.getElementById('lang-btn');
    if (lb) { lb.setAttribute('aria-label', t('language')); lb.title = t('language'); }
    const nb = document.getElementById('notif-btn');
    if (nb) nb.setAttribute('aria-label', t('notif_title'));
    const pb = document.getElementById('profile-btn');
    if (pb) pb.setAttribute('aria-label', t('profile'));
    document.querySelectorAll('#role-seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.role === S.role)));
    const vchip = document.getElementById('vchip');
    vchip.className = 'vchip ' + (S.shop.verification === 'Verified' ? 'verified' : 'pending');
    vchip.textContent = S.role === 'Supplier' ? `${S.supplier.name} · ${S.shop.verification}` : `${S.shop.verification === 'Verified' ? t('verified') : t('pending')} · ${S.shop.name}`;
    const offline = document.getElementById('offline-bar');
    offline.hidden = navigator.onLine !== false;
    const unread = S.notifications.filter((n) => !n.read).length;
    document.getElementById('bottomnav').innerHTML = `<div class="bottomnav-in">${navItems().map(([v, label, icon]) =>
      `<button type="button" data-action="go" data-view="${v}" ${S.ui.view === v ? 'aria-current="page"' : ''}>${icon}<span>${label}</span></button>`).join('')}</div>`;
    const badge = document.getElementById('notif-badge');
    if (badge) { badge.textContent = String(unread); badge.hidden = !unread; }
    const photo = S.role === 'Retailer' ? shopPhoto() : ''; const pimg = document.getElementById('profile-photo'); const pin = document.getElementById('profile-initials');
    if (pimg && pin) { pimg.src = photo || ''; pimg.hidden = !photo; pin.hidden = !!photo; pin.textContent = String(myProfileName() || 'K').trim().charAt(0).toUpperCase() || 'K'; }
    const topActions = document.getElementById('top-actions');
    if (topActions) topActions.querySelectorAll('#notif-btn, #profile-btn').forEach((b) => { b.hidden = !S.onboardingDone; });
    document.getElementById('rolebar').hidden = !S.onboardingDone;
    document.getElementById('bottomnav').hidden = !S.onboardingDone;
  }
  function go(view, opts = {}) {
    if (opts.order) S.ui.selectedOrder = opts.order;
    if (opts.req) S.ui.selectedRequest = opts.req;
    if (opts.variant) S.ui.selectedVariant = opts.variant;
    let v = view === 'more' ? 'profile' : view;
    if (S.role === 'Supplier' && v === 'inventory') v = 'requests';
    if (S.role === 'Supplier' && v === 'procure') v = 'requests';
    if (S.role !== 'Supplier' && v === 'requests') v = 'home';
    if (S.role !== 'Staff' && v === 'staff') v = 'home';
    if (S.role === 'Staff' && v === 'procure') v = 'staff';
    if (!S.onboardingDone) v = 'onboarding';
    S.ui.view = v; save(); renderAll(); window.scrollTo({ top: 0 });
  }
  function renderAll() {
    if (S.ui.view === 'more') S.ui.view = 'profile';
    // Sanitise stale/deep-linked views against the signed-in role so a
    // Retailer never lands on Supplier requests (or vice versa).
    if (S.onboardingDone) {
      if (S.role === 'Supplier' && (S.ui.view === 'inventory' || S.ui.view === 'procure')) S.ui.view = 'requests';
      if (S.role !== 'Supplier' && S.ui.view === 'requests') S.ui.view = 'home';
      if (S.role !== 'Staff' && S.ui.view === 'staff') S.ui.view = 'home';
      if (S.role === 'Staff' && S.ui.view === 'procure') S.ui.view = 'staff';
    }
    expireRequests();
    renderChrome();
    for (const v of VIEWS) {
      const el = document.getElementById('view-' + v);
      if (!el) continue;
      const active = (!S.onboardingDone && v === 'onboarding') || (S.onboardingDone && S.ui.view === v);
      el.hidden = !active;
      if (active) RENDER[v](el);
    }
  }
  const BANNERS = { onboarding: 'onb-banner', home: 'home-banner', inventory: 'inv-banner', sell: 'sell-banner', procure: 'proc-banner', requests: 'sup-banner', orders: 'ord-banner', staff: 'staff-banner', profile: 'more-banner' };
  function ok(msg) { save(); renderAll(); refreshPopup(); if (msg) showBanner(BANNERS[S.ui.view] || 'home-banner', 'ok', msg); }
  function fail(e) {
    const sheet = document.querySelector('#popup-root .sheet');
    if (sheet) { const d = document.createElement('div'); d.className = 'banner err'; d.innerHTML = `<strong>${esc(e.code || 'Error')}.</strong> ${esc(e.message)}`; sheet.prepend(d); return; }
    const id = BANNERS[S.ui.view] || 'home-banner'; const el = document.getElementById(id); if (el) showBanner(id, 'err', `<strong>${esc(e.code || 'Error')}.</strong> ${esc(e.message)}`); else alert(e.message);
  }
  const idemFor = (el) => { if (!el.dataset.idem) el.dataset.idem = uid('idem'); return el.dataset.idem; };

  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const a = el.dataset.action;
    try {
      if (a === 'popup-close') closePopup();
      else if (a === 'popup-backdrop') { if (e.target === el) closePopup(); }
      else if (a === 'lang-toggle') { const mob = document.querySelector('#ob-mobile'); if (mob) S.ui.onbDraft.mobile = mob.value; S.lang = S.lang === 'ta' ? 'en' : 'ta'; save(); renderAll(); }
      else if (a === 'open-notifications') { await refreshNotificationsLive(); openPopup(popupHTMLFor('notifications'), t('notif_title'), 'notifications'); }
      else if (a === 'notif-open') {
        const n = S.notifications.find((x) => x.id === el.dataset.id);
        if (n) { n.read = true; save(); }
        closePopup();
        if (n) { const tg = notifTarget(n); go(tg.view, { order: tg.order, req: tg.req, variant: tg.variant }); openTargetPopups(tg); }
      }
      else if (a === 'open-profile') go('profile');
      else if (a === 'stock-add-open') openPopup(popupHTMLFor('stock-add'), t('add_stock'), 'stock-add');
      else if (a === 'stock-count-open') openPopup(popupHTMLFor('stock-count'), t('count_stock'), 'stock-count');
      else if (a === 'stock-new-open') openPopup(popupHTMLFor('stock-new'), t('new_item'), 'stock-new');
      else if (a === 'profile-edit-open') openPopup(popupHTMLFor('profile-edit'), 'Edit profile', 'profile-edit');
      else if (a === 'supplier-open') openPopup(popupHTMLFor('supplier', el.dataset.name), el.dataset.name, 'supplier', el.dataset.name);
      else if (a === 'reqline-add') {
        syncReqLinesFromDOM();
        S.ui.reqLines.push({ variantId: (S.variants.find((v) => !v.provisional) || {}).id || '', qty: 10 }); save(); renderAll();
      }
      else if (a === 'reqline-remove') {
        syncReqLinesFromDOM();
        S.ui.reqLines.splice(Number(el.dataset.i), 1);
        if (!S.ui.reqLines.length) S.ui.reqLines = [{ variantId: (S.variants.find((v) => !v.provisional) || {}).id || '', qty: 25 }];
        save(); renderAll();
      }
      else if (a === 'consent-toggle') {
        const k = el.dataset.key; S.consents[k] = !S.consents[k]; save(); renderAll();
        if (API.live && k === 'location') { const sid = await ensureShopId(); if (sid) API.post('/location-consent', { shopId: sid, consent: S.consents.location }, uid('idem')).catch(() => {}); }
      }
      else if (a === 'star-rate') {
        const form = el.closest('form'); const inp = form ? form.elements[el.dataset.target] : null;
        if (inp) inp.value = el.dataset.value;
        el.closest('.stars').querySelectorAll('.star').forEach((s) => s.classList.toggle('on', Number(s.dataset.value) <= Number(el.dataset.value)));
      }
      else if (a === 'go') go(el.dataset.view);
      else if (a === 'goto-action') {
        const view = el.dataset.view;
        const variantId = el.dataset.variant || undefined;
        go(view, { order: el.dataset.order || undefined, req: el.dataset.req || undefined, variant: variantId });
        if (view === 'procure' && variantId) {
          // To-do "Buy urgently"/"Buy now" lands directly on the Buy Stock
          // form with the tapped item preselected — no variant popup
          // blocking the way. Seed reqLines explicitly: renderProcure's
          // preferred-item pick skips provisional (shop-created) variants,
          // so relying on selectedVariant alone preselects the wrong item
          // when the tapped variant is provisional (e.g. in-house Sugar).
          S.ui.reqLines = [{ variantId, qty: 25 }];
          save();
          renderAll();
        } else {
          openTargetPopups({ order: el.dataset.order || undefined, req: el.dataset.req || undefined, variant: variantId });
        }
      }
      else if (a === 'open-variant') { S.ui.selectedVariant = el.dataset.id; save(); openPopup(popupHTMLFor('variant', el.dataset.id), byName(el.dataset.id), 'variant', el.dataset.id); }
      else if (a === 'inv-filter') { S.ui.invFilter = el.dataset.f; save(); renderAll(); }
      else if (a === 'open-request') { S.ui.selectedRequest = el.dataset.id; save(); openPopup(popupHTMLFor('request', el.dataset.id), el.dataset.id, 'request', el.dataset.id); refreshBidCardsLive(el.dataset.id); }
      else if (a === 'open-order') { S.ui.selectedOrder = el.dataset.id; save(); openPopup(popupHTMLFor('order', el.dataset.id), el.dataset.id, 'order', el.dataset.id); }
      else if (a === 'onb-lang') { const mob = document.querySelector('#ob-mobile'); if (mob) S.ui.onbDraft.mobile = mob.value; S.lang = el.dataset.lang; save(); renderAll(); }
      else if (a === 'onb-geolocate') {
        const st = document.getElementById('onb-geo-status');
        if (!navigator.geolocation) { if (st) st.textContent = t('tc_location_not_available_type_the_address_instead'); return; }
        try {
          const pos = await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { timeout: 8000 }));
          S.ui.onbDraft.lat = pos.coords.latitude; S.ui.onbDraft.lng = pos.coords.longitude; save(); renderAll();
        } catch (_e) { if (st) st.textContent = t('tc_could_not_get_location_type_the_address_instead'); }
      }
      else if (a === 'onb-back') { S.ui.onbStep = Math.max(1, S.ui.onbStep - 1); save(); renderAll(); }
      else if (a === 'onb-resend') {
        if (API.live) await API.auth.requestOtp(S.ui.onbDraft.mobile || '');
        S.ui.otpAttempts = 0; S.ui.onbDraft.otpSent = true; save(); renderAll();
        showBanner('onb-banner', 'info', API.live && !API.demoAuth ? 'New code sent.' : 'New code sent. Demo code: <strong>123456</strong>');
      }
      else if (a === 'onb-submit') {
        // Staff never creates a shop (server rejects Staff at
        // /shops/verification): route straight to the staff workspace.
        if (S.role === 'Staff' || S.ui.onbDraft.atype === 'Staff') {
          S.onboardingDone = true; S.ui.view = 'staff'; save(); renderAll(); return;
        }
        const done = document.getElementById('onb-done');
        const d = S.ui.onbDraft;
        const result = API.live
          ? await API.post('/shops/verification', { gstin: d.gstin || null, shopName: d.shopname || '', address: d.address || '', category: d.category || 'Grocery', photoAttached: !!d.photoAttached, lat: d.lat, lng: d.lng }, uid('idem'))
          : evaluateShopVerification(d);
        if (d.shopname) S.shop.name = d.shopname;
        if (d.address) S.shop.address = d.address;
        if (d.category) S.shop.category = d.category;
        S.shop.gstin = d.gstin || '';
        S.shop.photoAttached = !!d.photoAttached;
        if (d.mobile) S.shop.phone = d.mobile;
        if (d.lat != null && d.lng != null) { S.shop.lat = d.lat; S.shop.lng = d.lng; }
        S.shop.verification = result.status;
        S.shop.verificationMethod = result.method;
        S.shop.verificationReasons = result.reasons;
        audit('verification.auto_evaluated', 'shop'); save();
        if (done) {
          done.hidden = false;
          if (result.status === 'Verified') {
            const how = result.method === 'GSTIN_DB' ? t('x_gst_found') : t('x_photo_name_addr');
            done.innerHTML = `<div class="banner ok" style="margin-top:12px"><strong>${t('x_verified')}</strong> ${how} You can start now.<br><button class="btn" type="button" data-action="enter-app" style="margin-top:10px">${t('start_using_k_assist')}</button></div>`;
          } else {
            done.innerHTML = `<div class="banner warn" style="margin-top:12px"><strong>${t('flagged_for_further_checks')}</strong> ${result.reasons.map((r) => FLAG_REASON_LABELS[r] || r).join('; ')} ${t('x_fix_steps_2_3')}<br><button class="btn ghost" type="button" data-action="onb-back" style="margin-top:10px">${t('back')}</button></div>`;
          }
        }
      }
      else if (a === 'enter-app') {
        if (S.shop.verification !== 'Verified') throw err('BLOCKED', t('e_not_verified_yet_fix_details_and_try_again'));
        // Server role wins in live mode; the step-2 pick only applies to
        // brand-new accounts with no /me role yet.
        if (!S.roleFromServer && S.ui.onbDraft && S.ui.onbDraft.atype) S.role = S.ui.onbDraft.atype;
        if (S.ui.onbDraft.photoDataUrl) S.shop.photoDataUrl = S.ui.onbDraft.photoDataUrl;
        S.onboardingDone = true; S.ui.view = S.role === 'Staff' ? 'staff' : 'home'; save(); renderAll();
        if (API.live) void refreshVariantsLive(true);
      }
      else if (a === 'movement-undo') {
        const m = S.movements.find((x) => x.id === el.dataset.id);
        if (m && !reversalOf(m)) {
          await commit('inventory.reverse', { movementId: m.id, reason: 'Undo from Recent sales' }, uid('idem'));
          ok(t('m_undone_stock_fixed'));
        }
      }
      else if (a === 'movement-redo') {
        const m = S.movements.find((x) => x.id === el.dataset.id);
        if (m && m.type === 'Reversal' && !reversalOf(m)) {
          await commit('inventory.redo', { movementId: m.id, reason: 'Redo of undone transaction' }, uid('idem'));
          ok(t('m_redone_stock_restored'));
        }
      }
      else if (a === 'reverse-open') {
        const m = S.movements.find((x) => x.id === el.dataset.mid);
        const box = document.getElementById('reverse-box');
        if (box && m) box.innerHTML = `<form data-form="inventory-reverse" style="margin-top:10px"><input type="hidden" name="movementId" value="${m.id}">
          <div class="banner warn">${t('undo')} <strong>${esc(m.type)} ${m.delta > 0 ? '+' : ''}${m.delta}</strong> of ${esc(byName(m.variantId))}?</div>
          <div class="field"><label for="rev-reason">${t('reason_required')}</label><input id="rev-reason" name="reason" required placeholder="${t('ph_e_g_wrong_quantity_entered')}"></div>
          <button class="btn danger" type="submit">${t('add_reversal_movement')}</button></form>`;
      }
      else if (a === 'bid-select') {
        const mode = el.dataset.mode === 'followup' ? 'accept-available' : el.dataset.mode;
        const res = await commit('bid.select', { requestId: el.dataset.req, bidId: el.dataset.bid, mode }, idemFor(el));
        if (el.dataset.mode === 'followup') { const r = S.requests.find((x) => x.id === el.dataset.req); const b = r.bids.find((x) => x.id === el.dataset.bid); const rem = r.qty - b.avail; if (rem > 0) await commit('request.followup', { requestId: r.id, bidId: b.id, closesAt: new Date(Date.now() + 24 * 3600e3).toISOString() }, uid('idem')); }
        S.ui.selectedOrder = res.ref; closePopup(); go('orders'); openPopup(popupHTMLFor('order', res.ref), res.ref, 'order', res.ref); showBanner('ord-banner', 'ok', `Order ${res.ref} created. Waiting for supplier.`);
      }
      else if (a === 'request-rerun') { await commit('request.rerun', { requestId: el.dataset.id }, idemFor(el)); S.ui.selectedRequest = el.dataset.id; ok(t('m_asking_again')); }
      else if (a === 'request-close') { await commit('request.close', { requestId: el.dataset.id }, idemFor(el)); ok(t('m_bidding_closed')); }
      else if (a === 'request-cancel') { await commit('request.cancel', { requestId: el.dataset.id }, idemFor(el)); ok(t('closed')); }
      else if (a === 'bid-withdraw') { await commit('supplier.bid.withdraw', { requestId: el.dataset.req, bidId: el.dataset.bid }, idemFor(el)); ok(t('m_bid_withdrawn')); }
      else if (a === 'order-accept') { await commit('order.transition', { orderId: el.dataset.id, action: 'accept' }, idemFor(el)); ok(t('m_order_accepted')); }
      else if (a === 'receipt-full') {
        const o = S.orders.find((x) => x.id === el.dataset.id);
        const qty = Math.max(0, o.dispatchedCum - o.receivedCum) || outstanding(o);
        if (!qty) throw err('VALIDATION', t('e_nothing_is_waiting_to_be_received_on_this_load'));
        const res = await commit('receipt.confirm', { orderId: o.id, qty, extra: false }, idemFor(el));
        ok(`${t('x_received_cap')} ${qty}. ${outstanding(o)} ${t('x_left')}.`);
      }
      else if (a === 'payment-ack') { await commit('payment.act', { orderId: el.dataset.order, paymentId: el.dataset.pay, action: 'ack' }, idemFor(el)); ok(t('m_payment_confirmed')); }
      else if (a === 'payment-dispute-open') {
        const box = document.getElementById('dispute-box-' + el.dataset.order);
        if (box) box.innerHTML = `<form data-form="payment-dispute" style="margin-top:8px"><input type="hidden" name="orderId" value="${el.dataset.order}"><input type="hidden" name="paymentId" value="${el.dataset.pay}">
          <div class="banner warn">${t('reason_needed')}</div>
          <div class="field"><label for="dp-reason">${t('dispute_reason')}</label><input id="dp-reason" name="reason" required placeholder="${t('ph_e_g_amount_differs_from_what_was_paid')}"></div>
          <button class="btn danger" type="submit">${t('dispute_this_payment')}</button></form>`;
      }
      else if (a === 'notif-read') {
        const n = S.notifications.find((x) => x.id === el.dataset.id);
        if (n) { n.read = true; save(); renderAll(); refreshPopup(); }
        if (API.live && n && n.server) { const sid = await ensureShopId(); if (sid) API.post('/notifications/read', { shopId: sid, ids: [n.id] }, uid('idem')).catch(() => {}); }
      }
      else if (a === 'notif-read-all') {
        const ids = S.notifications.filter((n) => n.server && !n.read).map((n) => n.id);
        S.notifications.forEach((n) => { n.read = true; }); save(); renderAll(); refreshPopup();
        if (API.live && ids.length) { const sid = await ensureShopId(); if (sid) API.post('/notifications/read', { shopId: sid, ids }, uid('idem')).catch(() => {}); }
      }
      else if (a === 'sync-now') {
        if (!navigator.onLine) { showBanner('more-banner', 'warn', t('bn_still_offline_saved_on_this_phone')); return; }
        const n = S.syncQueue.length; S.syncQueue = []; save(); renderAll(); showBanner('more-banner', 'ok', n ? `Synced ${n} item(s).` : 'All synced.');
      }
      else if (a === 'sign-out') { await API.auth.logout(); resetIdentityState(); variantsLiveAt = 0; S.onboardingDone = false; S.ui.onbStep = 1; S.ui.onbDraft = {}; S.ui.otpAttempts = 0; save(); renderAll(); showBanner('onb-banner', 'info', t('bn_signed_out_on_this_device')); }
      else if (a === 'reset-demo') { localStorage.removeItem(LS_KEY); localStorage.removeItem(LS_KEY + '.bak'); S = window.KASSIST_SEED(); S.ui = { view: 'home', selectedVariant: null, selectedOrder: null, selectedRequest: null, invFilter: 'all', invQuery: '', sortBids: 'price', staffQuery: 'shampoo', onbStep: 1, onbDraft: {}, otpAttempts: 0 }; save(); renderAll(); }
      else if (a === 'native-photo') {
        const N = window.KASSIST_NATIVE;
        if (!N || !N.isNative) throw err('NATIVE_ONLY', 'The Android camera is available inside the installed Android app. In this browser preview, use the file upload above.');
        if (!N.ready) throw err('NATIVE_NOT_READY', t('e_android_plugins_are_still_starting_wait_a_second_and_tap_again'));
        const dataUrl = await N.takePhoto('camera');
        if (!dataUrl) throw err('CAMERA_CANCELLED', t('e_no_photo_taken'));
        // Persist into the draft store: the WebView may reload on return from
        // the camera activity, which would lose a DOM-only preview.
        if (el.dataset.target === 'onb') S.ui.onbDraft.photoDataUrl = dataUrl;
        else if (el.dataset.target === 'ocr') S.ui.ocrPhotoDataUrl = dataUrl;
        else if (el.dataset.target === 'disc') { S.ui.discPhoto = S.ui.discPhoto || {}; S.ui.discPhoto[el.dataset.order] = dataUrl; }
        save();
        const boxId = el.dataset.target === 'ocr' ? 'ocr-preview' : el.dataset.target === 'disc' ? 'disc-preview-' + el.dataset.order : 'ob-photo-preview';
        const box = document.getElementById(boxId);
        if (box) box.innerHTML = `<img alt="Captured photo preview" style="max-width:100%;border-radius:6px;border:1px solid var(--line);margin-top:8px" src="${dataUrl}">`;
        window.__kassistNativePhoto = dataUrl;
        if (el.dataset.target === 'onb') { S.ui.onbDraft.photoAttached = true; save(); }
        const bid = BANNERS[S.ui.view]; if (bid) showBanner(bid, 'ok', 'Photo captured with the Android camera. It joins the same review flow as an uploaded file — nothing is submitted yet.');
      }
      else if (a === 'native-push') {
        const N = window.KASSIST_NATIVE;
        const status = document.getElementById('push-status');
        if (!N || !N.isNative) { if (status) status.textContent = t('tc_push_registration_is_available_inside_the_android_app_only'); return; }
        if (!N.ready) { if (status) status.textContent = t('tc_android_plugins_are_still_starting_try_again_in_a_second'); return; }
        const res = await N.enablePush();
        if (res.granted && res.token && API.live && API.push) { try { await API.push.registerToken(res.token); } catch (_e) { /* registration endpoint pending; token stays on device */ } }
        if (status) status.textContent = res.granted ? (res.token ? 'Push enabled on this device. Token saved locally for the backend (T-AWS-12) — delivery itself is not live yet.' : 'Permission granted, but no token arrived (FCM needs google-services.json from the AWS lane).') : 'Push permission was not granted.';
      }
    } catch (e2) { fail(e2); }
  });

  document.addEventListener('toggle', (e) => {
    const d = e.target;
    if (d && d.classList && d.classList.contains('report-box') && d.id.startsWith('report-box-')) {
      S.ui.reportOpen = S.ui.reportOpen || {}; S.ui.reportOpen[d.id.slice('report-box-'.length)] = d.open; save();
    }
  }, true);

  document.addEventListener('change', (e) => {
    const el = e.target;
    if (el.matches('[data-action-change="bid-sort"]')) { S.ui.sortBids = el.value; save(); renderAll(); return; }
    if (el.matches('[data-action-change="bid-filter"]')) { S.ui.bidFullOnly = el.checked; save(); renderAll(); return; }
    if (el.matches('[data-action-change="ocr-reviewed"]')) {
      const b = S.ocrBatch; if (!b) return;
      b.lines.forEach((l, i) => { const c = document.querySelector(`[name="lrev${i}"]`); if (c) l.reviewed = c.checked; });
      save(); renderAll(); return;
    }
    if (el.name === 'consent-location') { S.consents.location = el.checked; save(); renderAll(); }
    if (el.name === 'consent-mic') { S.consents.mic = el.checked; save(); renderAll(); }
    if (el.name === 'photos') {
      const form = el.closest('form'); const oid = form && form.elements['orderId'] ? form.elements['orderId'].value : '';
      const box = oid ? document.getElementById('disc-preview-' + oid) : null;
      if (box && el.files && el.files[0]) box.innerHTML = `<img alt="Selected photo preview" style="max-width:100%;border-radius:6px;border:1px solid var(--line);margin-top:8px" src="${URL.createObjectURL(el.files[0])}">`;
    }
    if (el.name === 'staffperm') { S.staffPerms[el.value] = el.checked; save(); renderAll(); }
    if (el.name === 'category' && el.closest('[data-form="onb-type"]')) { S.ui.onbDraft.category = el.value; save(); renderAll(); }
  });
  document.addEventListener('input', (e) => {
    const el = e.target;
    const mQty = el.name && el.name.match(/^rlQty(\d+)$/);
    if (mQty && S.ui.reqLines && S.ui.reqLines[Number(mQty[1])]) { S.ui.reqLines[Number(mQty[1])].qty = parseInt(el.value, 10) || 0; save(); return; }
    if (el.id === 'supplier-search') {
      S.ui.supplierQuery = el.value; save(); renderAll();
      const s2 = document.getElementById('supplier-search');
      if (s2) { s2.focus(); s2.setSelectionRange(s2.value.length, s2.value.length); }
      return;
    }
    if (!el.name || !el.closest('#view-onboarding')) return;
    S.ui.onbDraft[el.name] = el.type === 'checkbox' ? el.checked : el.value; save();
  });

  document.addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-form]');
    if (!form) return;
    e.preventDefault();
    const kind = form.dataset.form;
    try {
      if (kind === 'otp-request') {
        const mobile = formVal(form, 'mobile').replace(/\s/g, '');
        if (!/^(\+91)?[6-9]\d{9}$/.test(mobile)) throw err('VALIDATION', t('e_enter_a_valid_10_digit_mobile_number'));
        if (API.live) await API.auth.requestOtp(mobile);
        S.ui.onbDraft.mobile = formVal(form, 'mobile'); S.ui.onbDraft.otpSent = true; S.ui.otpAttempts = 0; save(); renderAll();
        showBanner('onb-banner', 'info', API.live && !API.demoAuth ? `Code sent to ${esc(mobile)}.` : `Code sent to ${esc(mobile)}. Demo code: <strong>123456</strong>`);
      } else if (kind === 'otp-verify') {
        if (S.ui.otpAttempts >= 3) throw err('THROTTLED', t('e_too_many_wrong_tries_resend_a_fresh_code_and_wait_a_minute'));
        try {
          await API.auth.verifyOtp(formVal(form, 'code'));
        } catch (e) {
          if (e.code === 'INVALID_OTP' || e.code === 'EXPIRED_OTP') {
            S.ui.otpAttempts += 1; save();
            throw err(e.code, e.message + ' No business profile was created. Attempts: ' + S.ui.otpAttempts);
          }
          throw e;
        }
        // New identity: never inherit the previous account's role/profile/
        // shop cache on this device. Server /me (live) decides the role;
        // the login-screen type pick only stands in offline demo mode.
        const selectedType = S.ui.onbDraft.atype || 'Retailer';
        const signedMobile = S.ui.onbDraft.mobile || '';
        resetIdentityState();
        S.meMobile = signedMobile;
        if (selectedType) S.ui.onbDraft.atype = selectedType;
        let serverRole = null;
        if (API.live) {
          try {
            const me = await API.get('/me');
            if (me && ['Retailer', 'Supplier', 'Staff'].includes(me.role)) { serverRole = me.role; S.role = me.role; S.roleFromServer = true; }
            if (me && me.shopIds && me.shopIds[0]) S.shopId = me.shopIds[0];
          } catch (_e) { /* new user / /me unavailable: onboarding decides below */ }
        }
        const enterStaff = serverRole === 'Staff' || (!API.live && selectedType === 'Staff');
        const returning = serverRole && (serverRole === 'Retailer' || serverRole === 'Supplier') && S.shopId;
        if (enterStaff) {
          S.role = 'Staff'; S.onboardingDone = true; S.ui.view = 'staff';
          const digits = (s) => String(s || '').replace(/\D/g, '').slice(-10);
          if (!S.memberships.some((x) => digits(x.mobile) && digits(x.mobile) === digits(signedMobile))) {
            S.memberships = [{ name: 'Staff', mobile: signedMobile || '—', perms: 'Shelf search only', status: 'Active' }];
          }
          variantsLiveAt = 0; save(); renderAll();
          if (API.live) void refreshVariantsLive(true);
        } else if (returning) {
          S.onboardingDone = true; S.ui.view = 'home';
          variantsLiveAt = 0; save(); renderAll();
          void refreshVariantsLive(true); void refreshMovementsLive(true);
        } else {
          if (serverRole) S.ui.onbDraft.atype = serverRole;
          else if (selectedType === 'Staff') S.ui.onbDraft.atype = 'Retailer';
          S.ui.onbStep = 2; save(); renderAll();
        }
      } else if (kind === 'onb-type') {
        const shopname = formVal(form, 'shopname'); const address = formVal(form, 'address');
        if (!shopname) throw err('VALIDATION', t('e_shop_name_is_required_step_2_shop_details'));
        if (!address) throw err('VALIDATION', t('e_shop_location_address_is_required_step_2_shop_details'));
        S.ui.onbDraft.atype = formVal(form, 'atype') || 'Retailer'; S.ui.onbDraft.category = formVal(form, 'category') || 'Grocery';
        S.ui.onbDraft.shopname = shopname; S.ui.onbDraft.address = address;
        S.ui.onbStep = 3; save(); renderAll();
      } else if (kind === 'onb-evidence') {
        const gstin = formVal(form, 'gstin').toUpperCase().replace(/\s/g, '');
        const gstinEl = form.querySelector('#ob-gstin'); const gstinErr = form.querySelector('#gstin-err');
        if (gstin && !GSTIN_RE.test(gstin)) {
          gstinEl.setAttribute('aria-invalid', 'true'); gstinErr.hidden = false;
          gstinErr.textContent = 'This GSTIN format looks wrong (2 digits, 5 letters, 4 digits, letter, Z, alphanum). Fix it, or clear it and continue with the shop-photo route.';
          return;
        }
        const photoAttached = !!(S.ui.onbDraft.photoAttached || (form.elements.photo && form.elements.photo.files && form.elements.photo.files.length));
        S.ui.onbDraft = { ...S.ui.onbDraft, gstin, photoAttached, locConsent: form.elements.locConsent.checked };
        S.ui.onbStep = 4; save(); renderAll();
      } else if (kind === 'inventory-add') {
        const qty = parseInt(formVal(form, 'qty'), 10);
        if (!qty || qty < 1) throw err('VALIDATION', t('e_quantity_must_be_at_least_1'));
        const v = findVariantByName(formVal(form, 'variantName'));
        if (!v) throw err('VALIDATION', t('e_pick_an_item_from_the_list'));
        await commit('inventory.add', { variantId: v.id, qty, kind: formVal(form, 'kind') || 'Purchase', note: null }, idemFor(form));
        S.ui.selectedVariant = v.id; closePopup();
        ok(`Added. Now ${variant(v.id).qty} in stock.`);
      } else if (kind === 'reconcile') {
        const v = findVariantByName(formVal(form, 'variantName'));
        if (!v) throw err('VALIDATION', t('e_pick_an_item_from_the_list'));
        const counted = parseInt(formVal(form, 'counted'), 10);
        const delta = counted - v.qty;
        if (!delta) { showBanner('inv-banner', 'info', t('bn_count_is_correct')); return; }
        if (!confirm(`System shows ${v.qty}, you counted ${counted}. Post an Adjustment of ${delta > 0 ? '+' : ''}${delta}?`)) return;
        await commit('inventory.reconcile', { variantId: v.id, counted }, idemFor(form));
        closePopup();
        ok(`${byName(v.id)}: now ${variant(v.id).qty}.`);
      } else if (kind === 'proposal') {
        const qty = parseInt(formVal(form, 'qty'), 10) || 0;
        const shelfVal = formatRackShelf(formVal(form, 'rack'), formVal(form, 'shelf')) || undefined;
        const priceRaw = formVal(form, 'price');
        const pricePaise = priceRaw === '' ? null : Math.round(parseFloat(priceRaw) * 100);
        if (pricePaise != null && (!Number.isFinite(pricePaise) || pricePaise < 0)) throw err('VALIDATION', t('e_price_must_be_a_non_negative_number'));
        const thresholdRaw = parseInt(formVal(form, 'threshold'), 10);
        const threshold = Number.isNaN(thresholdRaw) || thresholdRaw < 0 ? 0 : thresholdRaw;
        const res = await commit('proposal.submit', { name: formVal(form, 'name'), nameTa: formVal(form, 'nameTa'), qty, shelf: shelfVal, pricePaise, threshold }, idemFor(form));
        S.ui.selectedVariant = res.ref; closePopup(); ok(t('m_saved_to_stock'));
      } else if (kind === 'variant-update') {
        const price = formVal(form, 'price'); const threshold = parseInt(formVal(form, 'threshold'), 10);
        const shelfVal = formatRackShelf(formVal(form, 'rack'), formVal(form, 'shelf')) || undefined;
        await commit('variant.update', { variantId: formVal(form, 'variantId'), pricePaise: price === '' ? null : Math.round(parseFloat(price) * 100), threshold: Number.isNaN(threshold) ? 0 : threshold, shelf: shelfVal }, idemFor(form));
        ok(t('bn_saved'));
      } else if (kind === 'inventory-reverse') {
        await commit('inventory.reverse', { movementId: formVal(form, 'movementId'), reason: formVal(form, 'reason') }, idemFor(form));
        ok(t('m_undone_stock_fixed'));
      } else if (kind === 'sale-manual') {
        const name = formVal(form, 'variantName');
        if (!name) throw err('VALIDATION', t('e_pick_the_product_name'));
        let v = findVariantByName(name);
        if (!v) { const hits = matchingVariants(name); if (hits.length === 1) v = hits[0]; }
        if (!v) throw err('VALIDATION', t('e_pick_one_product_from_the_search_list'));
        const qty = parseInt(formVal(form, 'qty'), 10);
        if (!Number.isInteger(qty) || qty < 1) throw err('VALIDATION', t('e_qty_must_be_at_least_1'));
        await commit('sale.confirm', { items: [{ variantId: v.id, qty }], source: 'ManualSale' }, idemFor(form));
        if (!navigator.onLine) S.syncQueue.push({ idempotencyKey: uid('sync'), type: 'sale.confirm', attempts: 0 });
        ok(`Sale done: ${byName(v.id)} ×${qty}. See Recent sales on Home.`);
      } else if (kind === 'ocr-start') {
        const purpose = formVal(form, 'purpose');
        const batch = await API.ocr.extractBatch({ purpose });
        S.ocrBatch = { purpose, status: batch.status || 'NeedsReview', lines: batch.lines };
        save(); renderAll(); showBanner('sell-banner', 'info', batch.mock ? 'Demo: 3 lines found. Please check.' : 'Lines found. Please check.');
      } else if (kind === 'ocr-confirm') {
        const b = S.ocrBatch; if (!b) return;
        const lines = b.lines.map((l, i) => ({ variantId: formVal(form, 'lvar' + i), qty: parseInt(formVal(form, 'lqty' + i), 10) || l.qty, include: form.elements['luse' + i].checked })).filter((l) => l.include);
        if (b.lines.some((l, i) => l.confidence < 0.8 && !form.elements['lrev' + i].checked)) throw err('VALIDATION', 'Review each uncertain line (tick “reviewed”) before confirming — bulk-confirm of unchecked lines is blocked.');
        if (!lines.length) throw err('VALIDATION', t('e_no_lines_included'));
        const res = await commit('ocr.confirm', { purpose: b.purpose, lines }, idemFor(form));
        S.ocrBatch = null; S.ui.ocrPhotoDataUrl = null; save();
        ok(`Added ${(res.refs || []).length} item(s) to stock.`);
      } else if (kind === 'request-new') {
        if (S.shop.verification !== 'Verified') throw err('BLOCKED', 'Flagged (Requires Review) shops cannot publish, bid, or order yet (BR-12). You can still prepare stock.');
        syncReqLinesFromDOM();
        const items = (S.ui.reqLines || []).map((ln, i) => ({ variantId: formVal(form, 'rlVariant' + i) || ln.variantId, qty: parseInt(formVal(form, 'rlQty' + i), 10) || 0 })).filter((it) => it.variantId);
        if (!items.length) throw err('VALIDATION', t('e_add_at_least_one_item'));
        if (items.some((it) => it.qty < 1)) throw err('VALIDATION', t('e_quantity_must_be_at_least_1_for_every_item'));
        const closesRaw = formVal(form, 'closesAt');
        const closesDate = closesRaw ? new Date(closesRaw) : null;
        if (!closesDate || Number.isNaN(closesDate.getTime())) throw err('VALIDATION', t('e_pick_the_closing_date_and_time'));
        if ((closesDate - Date.now()) < 5 * 60000) throw err('VALIDATION', t('e_closing_time_must_be_at_least_5_minutes_from_now'));
        const res = await commit('request.publish', { items, urgency: formVal(form, 'urgency'), closesAt: closesDate.toISOString() }, idemFor(form));
        S.ui.reqLines = null;
        S.ui.selectedRequest = res.ref; ok(`Request sent. Suppliers can bid now.`);
      } else if (kind === 'supplier-bid') {
        const avail = parseInt(formVal(form, 'avail'), 10); const unit = Math.round(parseFloat(formVal(form, 'unit')) * 100);
        if (!avail || avail < 1 || !unit) throw err('VALIDATION', t('e_quantity_and_unit_price_are_required'));
        const deliveryRaw = formVal(form, 'delivery');
        const deliveryDate = deliveryRaw ? new Date(deliveryRaw) : null;
        if (!deliveryDate || Number.isNaN(deliveryDate.getTime())) throw err('VALIDATION', t('e_pick_the_expected_delivery_date_and_time'));
        const res = await commit('supplier.bid', { requestId: formVal(form, 'requestId'), avail, unitPaise: unit, delivery: deliveryDate.toISOString() }, idemFor(form));
        ok(`Bid sent: ${rs(unit * avail)} total.`);
      } else if (kind === 'supplier-area') {
        const avail = [...form.querySelectorAll('[name="avail"]:checked')].map((c) => c.value);
        await commit('supplier.update', { areaText: formVal(form, 'areaText'), radiusKm: parseInt(formVal(form, 'radiusKm'), 10) || 12, availability: avail }, idemFor(form));
        ok(t('bn_saved'));
      } else if (kind === 'order-reject') { await commit('order.transition', { orderId: formVal(form, 'orderId'), action: 'reject', reason: formVal(form, 'reason') }, idemFor(form)); ok(t('m_order_rejected')); }
      else if (kind === 'order-dispatch') {
        const qty = parseInt(formVal(form, 'qty'), 10); const o = S.orders.find((x) => x.id === formVal(form, 'orderId'));
        if (!qty || qty < 1 || qty > outstanding(o)) throw err('VALIDATION', `${t('x_load_must')}${outstanding(o)}${t('x_out_qty_note')}`);
        const personName = formVal(form, 'deliveryPerson') || null;
        const person = (S.deliveryPersons || []).find((d) => d.name === personName) || null;
        await commit('order.dispatch', { orderId: o.id, qty, delay: formVal(form, 'delay') || null, deliveryPerson: personName, vehicleNo: person?.vehicleNo || null, contact: person?.mobile || null }, idemFor(form));
        ok(`Sent ${qty}.`);
      } else if (kind === 'order-supplier-cancel') {
        const reason = formVal(form, 'reason');
        if (!reason) throw err('VALIDATION', t('e_choose_a_cancellation_reason_reason_less_supplier_cancels_are_rejected'));
        await commit('order.transition', { orderId: formVal(form, 'orderId'), action: 'supplier-cancel', reason }, idemFor(form));
        ok(t('m_cancelled'));
      } else if (kind === 'order-retailer-cancel') { await commit('order.transition', { orderId: formVal(form, 'orderId'), action: 'retailer-cancel', reason: formVal(form, 'reason') }, idemFor(form)); ok(t('m_cancelled')); }
      else if (kind === 'order-remainder') {
        const qty = parseInt(formVal(form, 'qty'), 10); const o = S.orders.find((x) => x.id === formVal(form, 'orderId'));
        if (!qty || qty < 1 || qty > outstanding(o)) throw err('VALIDATION', `${t('x_adjust')} 1–${outstanding(o)} ${t('x_units_word')}.`);
        await commit('order.transition', { orderId: o.id, action: 'remainder-adjust', qty, reason: 'Remainder will not be delivered' }, idemFor(form));
        ok(`Reduced by ${qty}. Payable: ${rs(currentPayable(o))}.`);
      } else if (kind === 'receipt-confirm') {
        const o = S.orders.find((x) => x.id === formVal(form, 'orderId'));
        const qty = parseInt(formVal(form, 'qty'), 10);
        if (!qty || qty < 1) throw err('VALIDATION', t('e_enter_the_actual_quantity_received_for_this_load'));
        const extra = form.elements.extra.checked;
        const res = await commit('receipt.confirm', { orderId: o.id, qty, extra }, idemFor(form));
        ok(`${t('x_received_cap')} ${qty}. ${outstanding(o)} ${t('x_left')}.`);
      } else if (kind === 'discrepancy-report') {
        const o = S.orders.find((x) => x.id === formVal(form, 'orderId'));
        const photos = form.querySelector('[name="photos"]').files ? form.querySelector('[name="photos"]').files.length : 0;
        const dtype = formVal(form, 'dtype');
        await commit('discrepancy.report', { orderId: o.id, dtype, qty: parseInt(formVal(form, 'qty'), 10) || 1, comment: formVal(form, 'comment'), expected: o.dispatchedCum, received: o.receivedCum, photos }, idemFor(form));
        notify(t('m_issue_reported') + o.id, `${dtype} reported by ${myParty()}.`, 'warn');
        // Photos leave the screen once reported (stored server-side in live mode); menu closes, type stays remembered.
        S.ui.discType = S.ui.discType || {}; S.ui.discType[o.id] = dtype;
        S.ui.reportOpen = S.ui.reportOpen || {}; S.ui.reportOpen[o.id] = false;
        if (S.ui.discPhoto) delete S.ui.discPhoto[o.id];
        save();
        ok(t('m_problem_reported'));
      } else if (kind === 'discrepancy-respond') {
        await commit('discrepancy.respond', { orderId: formVal(form, 'orderId'), discId: formVal(form, 'discId'), text: formVal(form, 'text'), resolve: form.dataset.resolve === '1' }, idemFor(form));
        ok(t('m_reply_added_to_the_issue_thread'));
      } else if (kind === 'payment-record') {
        const amount = Math.round(parseFloat(formVal(form, 'amount')) * 100);
        if (!amount || amount < 1) throw err('VALIDATION', t('e_enter_the_amount_paid'));
        const res = await commit('payment.record', { orderId: formVal(form, 'orderId'), amountPaise: amount, mode: formVal(form, 'mode'), ref: formVal(form, 'ref') }, idemFor(form));
        ok(`Payment recorded. Waiting for confirmation.`);
      } else if (kind === 'payment-dispute') {
        await commit('payment.act', { orderId: formVal(form, 'orderId'), paymentId: formVal(form, 'paymentId'), action: 'dispute', reason: formVal(form, 'reason') }, idemFor(form));
        ok(t('m_marked_as_not_correct'));
      } else if (kind === 'review-submit') {
        const vals = [0, 1, 2, 3].map((i) => parseInt(formVal(form, 'r' + i), 10) || 0).filter((v) => v > 0);
        const overall = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
        await commit('review.submit', { orderId: formVal(form, 'orderId'), overall, ratings: vals, comment: formVal(form, 'comment'), from: myParty(), direction: S.role }, idemFor(form));
        ok(t('m_review_published'));
      } else if (kind === 'membership-invite') {
        const mobile = formVal(form, 'mobile');
        await commit('membership.invite', { mobile, perms: formVal(form, 'perms') }, idemFor(form));
        ok(`Invite sent to ${esc(mobile)}.`);
      } else if (kind === 'delivery-person-add') {
        const mobile = formVal(form, 'mobile');
        await commit('deliveryPerson.add', { name: formVal(form, 'name'), mobile, vehicleNo: formVal(form, 'vehicleNo') }, idemFor(form));
        ok(`Delivery person added: ${esc(formVal(form, 'name'))}.`);
      } else if (kind === 'profile-edit') {
        S.shop.name = formVal(form, 'name') || S.shop.name; S.shop.address = formVal(form, 'address') || S.shop.address;
        const res = evaluateShopVerification({ gstin: S.shop.gstin, shopname: S.shop.name, address: S.shop.address, photoAttached: S.shop.photoAttached, category: S.shop.category });
        S.shop.verification = res.status; S.shop.verificationMethod = res.method; S.shop.verificationReasons = res.reasons;
        audit('profile.identity_edit', 'shop'); save(); closePopup(); renderAll();
        if (res.status === 'Verified') showBanner('more-banner', 'ok', t('bn_saved_and_verified'));
        else showBanner('more-banner', 'warn', `Saved. Needs a re-check: ${res.reasons.map((r) => FLAG_REASON_LABELS[r] || r).join('; ')}.`);
      } else if (kind === 'supplier-profile-edit') {
        S.shop.address = formVal(form, 'address') || S.shop.address;
        await commit('supplier.update', { name: formVal(form, 'name') || S.supplier.name, areaText: formVal(form, 'areaText') || S.supplier.areaText, radiusKm: parseInt(formVal(form, 'radiusKm'), 10) || 12, availability: S.supplier.availability }, idemFor(form));
        save(); closePopup(); renderAll(); showBanner('more-banner', 'ok', t('bn_saved'));
      }
    } catch (e2) { fail(e2); }
  });
  // discrepancy reply/resolve buttons share one form: remember intent
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-form="discrepancy-respond"] button[type="submit"]');
    if (b) b.closest('form').dataset.resolve = b.value === 'resolve' ? '1' : '0';
  });

  window.addEventListener('online', () => renderChrome());
  window.addEventListener('offline', () => renderChrome());
  // Native (Capacitor) hooks — no-ops in the browser preview.
  function initNativeHooks() {
    const N = window.KASSIST_NATIVE;
    if (!N || !N.ready) return;
    N.onNetworkChange((s) => { const bar = document.getElementById('offline-bar'); if (bar) bar.hidden = s.connected; });
    N.onAppEvent((ev) => {
      if (ev === 'back' && S.onboardingDone && S.ui.view !== 'home') go('home');
      if (ev === 'state:true' && S.onboardingDone) { void refreshNotificationsLive(); void refreshMovementsLive(true); void refreshVariantsLive(true); }
    });
    if (S.ui.view === 'more') renderAll();
  }
  window.addEventListener('kassist:native-ready', initNativeHooks);
  window.addEventListener('kassist:native-error', () => { const el = document.getElementById('native-status'); if (el) el.textContent = t('tc_android_plugins_failed_to_load_check_the_app_build_vendor_sync'); });
  initNativeHooks();
  window.addEventListener('beforeunload', save);

  // Foreground notification surfacing while the app is open: poll the inbox
  // (30s + on becoming visible) so counterparty events toast without a
  // bell tap or app restart; FCM foreground pushes arrive via
  // kassist:push-received from the native bridge.
  if (API.live) {
    setInterval(() => {
      if (document.visibilityState === 'visible' && S.onboardingDone) { void refreshNotificationsLive(); void refreshMovementsLive(); void refreshVariantsLive(); }
    }, 30000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && S.onboardingDone) { void refreshNotificationsLive(); void refreshMovementsLive(true); void refreshVariantsLive(true); }
    });
  }
  window.addEventListener('kassist:push-received', (e) => {
    const d = (e && e.detail) || {};
    const n = { id: 'push-' + Date.now(), title: d.title || 'Notification', body: d.body || '', kind: 'info', read: false, eventAt: new Date().toISOString(), server: false };
    S.notifications.unshift(n);
    S.notifications = S.notifications.slice(0, 50);
    save(); renderChrome();
    showNotifToast(n.title, n.body);
  });
  document.getElementById('notif-toast')?.addEventListener('click', async () => {
    const el = document.getElementById('notif-toast');
    if (el) el.hidden = true;
    await refreshNotificationsLive();
    openPopup(popupHTMLFor('notifications'), t('notif_title'), 'notifications');
  });

  // Header controls (static chrome in index.html)
  document.querySelectorAll('#lang-seg button').forEach((b) => b.addEventListener('click', () => {
    const mob = document.querySelector('#ob-mobile'); if (mob) S.ui.onbDraft.mobile = mob.value;
    S.lang = b.dataset.lang; save(); renderAll();
  }));
  document.querySelectorAll('#role-seg button').forEach((b) => b.addEventListener('click', () => {
    S.role = b.dataset.role;
    if (S.role === 'Supplier' && ['inventory', 'procure', 'sell'].includes(S.ui.view)) S.ui.view = 'requests';
    if (S.role === 'Staff' && ['procure', 'requests'].includes(S.ui.view)) S.ui.view = 'staff';
    save(); renderAll();
  }));

  // Preview deep links: ?demo=1 enters the demo shop; ?role=Supplier&view=orders jumps straight there.
  try {
    const qs = new URLSearchParams(location.search);
    if (qs.get('demo')) S.onboardingDone = true;
    if (qs.get('role') && ['Retailer', 'Supplier', 'Staff'].includes(qs.get('role'))) S.role = qs.get('role');
    if (qs.get('view')) S.ui.view = qs.get('view');
    if (qs.get('order')) S.ui.selectedOrder = qs.get('order');
    if (qs.get('req')) S.ui.selectedRequest = qs.get('req');
    if (qs.get('variant')) S.ui.selectedVariant = qs.get('variant');
  } catch { /* file:// without search params */ }

  save();
  renderAll();
})();
