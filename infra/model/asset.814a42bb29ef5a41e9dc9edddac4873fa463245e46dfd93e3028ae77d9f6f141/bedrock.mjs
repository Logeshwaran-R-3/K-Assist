// Bedrock optional-assist logic (T-AWS-17 / FR-AWS-005, OD-25).
// Flag-gated, default OFF: with assist disabled the resolver behaviour is
// byte-identical passthrough (parity AC). When enabled, prompts carry
// candidate labels only (PII-minimised: no mobiles, addresses or amounts
// beyond candidate display names supplied by the resolver).

export function assistCandidates({ enabled, modelId, candidates = [], query = '' }) {
  if (!enabled) return { assisted: false, reason: 'flag_off', candidates };
  if (!modelId) return { assisted: false, reason: 'model_not_configured', candidates };
  return {
    assisted: true,
    reason: 'prompt_ready',
    prompt: buildRankPrompt(query, candidates),
    candidates,
  };
}

export function buildRankPrompt(query, candidates = []) {
  const names = candidates.map((c) => String(c.displayName ?? c.name ?? c.id ?? '')).filter(Boolean);
  return [
    'Rank these product candidates for the shopper query. Reply with candidate numbers in best-first order only.',
    `Query: ${String(query).slice(0, 200)}`,
    `Candidates: ${names.map((n, i) => `${i + 1}. ${n}`).join('; ').slice(0, 1000)}`,
  ].join('\n');
}

export function parseRanking(text, candidates = []) {
  const order = [];
  for (const ch of String(text ?? '')) {
    if (ch >= '1' && ch <= '9') {
      const idx = Number(ch) - 1;
      if (candidates[idx] && !order.includes(candidates[idx])) order.push(candidates[idx]);
    }
  }
  return order;
}
