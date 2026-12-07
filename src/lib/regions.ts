/**
 * Cloud Run regions a store backend can run in. One add to cart is about 86 database
 * queries in a row, so the backend must run next to its database: pick the region
 * closest to the database.
 *
 * `vercel` is the Vercel function region nearest to it. The storefront's server code
 * (pages and the /api proxy) runs there; Vercel's default is Washington DC (iad1),
 * which sent every request from an Indian shop to the US and back.
 */
export const BACKEND_REGIONS = [
  { id: 'asia-south1', label: 'Mumbai, India', vercel: 'bom1' },
  { id: 'asia-south2', label: 'Delhi, India', vercel: 'bom1' },
  { id: 'asia-southeast1', label: 'Singapore', vercel: 'sin1' },
  { id: 'australia-southeast1', label: 'Sydney, Australia', vercel: 'syd1' },
  { id: 'europe-west1', label: 'Belgium', vercel: 'cdg1' },
  { id: 'europe-west3', label: 'Frankfurt, Germany', vercel: 'fra1' },
  { id: 'us-central1', label: 'Iowa, USA', vercel: 'cle1' },
  { id: 'us-east1', label: 'South Carolina, USA', vercel: 'iad1' },
] as const;

export function isBackendRegion(id: string): boolean {
  return BACKEND_REGIONS.some((region) => region.id === id);
}

/** The Vercel function region for a store whose backend runs in `cloudRunRegion`. */
export function vercelRegionFor(cloudRunRegion: string): string {
  return BACKEND_REGIONS.find((region) => region.id === cloudRunRegion)?.vercel ?? 'iad1';
}
