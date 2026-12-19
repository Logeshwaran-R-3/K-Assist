// Location port logic (T-AWS-14 / FR-AWS-007): write-time geocoding with
// manual-pin fallback. Location Service receives addresses only at
// write time (never per-bid queries with precise retailer coords — SDD §24).

export function buildGeocodeParams({ indexName, address, maxResults = 1 }) {
  if (!indexName) throw new Error('indexName is required');
  if (!String(address ?? '').trim()) throw new Error('address is required');
  return { IndexName: indexName, Text: String(address).trim(), MaxResults: maxResults };
}

// First SearchPlaceByText result -> {lat,lng,label}; null when no result.
export function parseGeocodeResult(response) {
  const first = response?.Results?.[0];
  if (!first?.Place?.Geometry?.Point) return null;
  const [lng, lat] = first.Place.Geometry.Point;
  return { lat, lng, label: first.Place.Label ?? null };
}

// Outage/empty-result fallback: keep the manual pin/address, flag reduced
// discovery radius (FR-ONB-004) — never invent coordinates.
export function geocodeFallback(reason) {
  return { geocoded: false, reason, lat: null, lng: null, discoveryRadiusReduced: true };
}

export function geocodeOrFallback(response, reason = 'geocode_unavailable') {
  const hit = parseGeocodeResult(response);
  return hit ? { geocoded: true, ...hit, discoveryRadiusReduced: false } : geocodeFallback(reason);
}
