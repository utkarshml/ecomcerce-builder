/**
 * Where a store backend can run. Backends run as containers on the builder's own
 * server, so there is one choice. One add to cart is about 86 database queries in a
 * row, so the database should be on (or next to) this server too.
 *
 * `vercel` is the Vercel function region nearest to it. The storefront's server code
 * (pages and the /api proxy) runs there; Vercel's default is Washington DC (iad1).
 */
const vercelRegion = process.env.VERCEL_FUNCTION_REGION?.trim() || 'bom1';

export const BACKEND_REGIONS: ReadonlyArray<{ id: string; label: string; vercel: string }> = [
  { id: 'local', label: 'This server', vercel: vercelRegion },
];

export function isBackendRegion(id: string): boolean {
  return BACKEND_REGIONS.some((region) => region.id === id);
}

/** The Vercel function region for a store whose backend runs in `region`. */
export function vercelRegionFor(region: string): string {
  return BACKEND_REGIONS.find((item) => item.id === region)?.vercel ?? vercelRegion;
}
