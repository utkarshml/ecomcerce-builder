import { z } from 'zod';
import { fail, handleAsUser, ok, parseBody } from '@/lib/api';
import { connectDomain, domainStatus, normalizeDomain } from '@/lib/provision/domains';
import { findStore } from '@/lib/stores';

const schema = z.object({ domain: z.string().min(1, 'Enter a domain name.') });

/** Current state of the store's custom domain, including the DNS records still needed. */
export function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    if (!store) return fail('Store not found.', 404);
    return ok(await domainStatus(store));
  });
}

/** Attaches a custom domain to the store's storefront. */
export function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    if (!store) return fail('Store not found.', 404);

    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;
    const domain = normalizeDomain(body.data.domain);
    if (!domain)
      return fail('That does not look like a domain name. Use something like shop.example.com.');

    return ok(await connectDomain(store, domain));
  });
}
