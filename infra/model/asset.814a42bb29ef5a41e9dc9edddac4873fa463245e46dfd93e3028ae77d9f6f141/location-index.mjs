// Geocode Lambda (T-AWS-14): write-time address -> cached coordinates.
// Invoked by domain Lambdas (shop/service-area writes) with
// {address, indexName?}; returns geocodeOrFallback decision. On any SDK
// error the manual-pin fallback is returned (never fabricated coords).
import { LocationClient, SearchPlaceByTextCommand } from '@aws-sdk/client-location';
import { buildGeocodeParams, geocodeOrFallback } from './location.mjs';

const client = new LocationClient({});
const INDEX = process.env.PLACE_INDEX_NAME || 'kassist-places';

export async function handler(event) {
  try {
    const params = buildGeocodeParams({ indexName: event.indexName ?? INDEX, address: event.address });
    const out = await client.send(new SearchPlaceByTextCommand(params));
    const result = geocodeOrFallback(out, 'no_geocode_result');
    console.log(JSON.stringify({ type: 'geocode', geocoded: result.geocoded, reason: result.reason ?? null }));
    return result;
  } catch (e) {
    console.log(JSON.stringify({ type: 'geocode', geocoded: false, reason: 'geocode_unavailable' }));
    return { geocoded: false, reason: 'geocode_unavailable', lat: null, lng: null, discoveryRadiusReduced: true };
  }
}
