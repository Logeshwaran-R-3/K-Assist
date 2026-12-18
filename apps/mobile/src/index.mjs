// Mobile shell primitives (T-013): i18n + offline draft store + sync queue.
// Framework-free on purpose (OD-01 pending): Flutter/RN screens bind to these APIs.
// Persistence adapter interface: { load(): object|null, save(state): void }
// Production adapters: secure storage / SQLite. Tests use a JSON-file adapter to
// prove drafts survive an app kill (new store instance over the same file).

export const STRINGS = {
  en: {
    app_title: 'K-Assist',
    voice_tap_to_talk: 'Tap to talk — name the items sold',
    confirm_sale: 'Confirm sale',
    low_stock: 'Low stock',
    out_of_stock: 'Out of stock',
    replenish: 'Replenish',
    order_received_full: 'Order received: Full Qty',
    order_received_partial: 'Order received: Partial',
  },
  ta: {
    app_title: 'K-Assist',
    voice_tap_to_talk: 'பேசத் தட்டவும் — விற்ற பொருட்களைச் சொல்லவும்',
    confirm_sale: 'விற்பனையை உறுதிப்படுத்தவும்',
    low_stock: 'குறைந்த இருப்பு',
    out_of_stock: 'இருப்பு இல்லை',
    replenish: 'மீண்டும் வாங்கவும்',
    order_received_full: 'ஆர்டர் கிடைத்தது: முழு அளவு',
    order_received_partial: 'ஆர்டர் கிடைத்தது: பகுதி அளவு',
  },
};

export function createI18n(initial = 'en') {
  let lang = STRINGS[initial] ? initial : 'en';
  return {
    get lang() { return lang; },
    setLanguage(next) { if (STRINGS[next]) lang = next; return lang; },
    t(key) { return STRINGS[lang][key] ?? STRINGS.en[key] ?? key; },
    keys: () => Object.keys(STRINGS.en),
  };
}

export function createDraftStore(adapter) {
  // adapter: {load(): (object|null), save(state): void} — sync KV/file/SQLite adapter.
  let state = adapter.load() ?? { drafts: {}, queue: [] };
  const persist = () => adapter.save(state);
  return {
    saveDraft(id, data) { state.drafts[id] = { ...data, updatedAt: new Date().toISOString() }; persist(); },
    getDraft(id) { return state.drafts[id] ?? null; },
    listDrafts() { return Object.entries(state.drafts).map(([id, d]) => ({ id, ...d })); },
    discardDraft(id) { delete state.drafts[id]; persist(); },
    enqueue(item) {
      // item: {idempotencyKey, type, payload} — key retained across retries (FR-XCU-003).
      if (!item.idempotencyKey) throw new Error('sync item requires idempotencyKey');
      if (state.queue.some((q) => q.idempotencyKey === item.idempotencyKey)) return false;
      state.queue.push({ ...item, attempts: 0 }); persist(); return true;
    },
    pendingQueue() { return [...state.queue]; },
    async drainQueue(send) {
      // send(item) -> truthy on server accept. Stop at first failure to preserve order.
      let sent = 0;
      while (state.queue.length) {
        const item = state.queue[0];
        try {
          const ok = await send(item);
          if (!ok) break;
        } catch { item.attempts++; persist(); break; }
        state.queue.shift(); sent++;
      }
      persist();
      return { sent, remaining: state.queue.length };
    },
    snapshot() { return structuredClone(state); },
  };
}

// Minimal persistence adapters.
export function memoryAdapter() {
  let data = null;
  return { load: () => data, save: (s) => { data = structuredClone(s); } };
}
export function fileAdapter(path, fs) {
  // fs injected ({readFileSync, writeFileSync, existsSync}) so tests stay hermetic.
  return {
    load() { return fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, 'utf8')) : null; },
    save(s) { fs.writeFileSync(path, JSON.stringify(s)); },
  };
}
