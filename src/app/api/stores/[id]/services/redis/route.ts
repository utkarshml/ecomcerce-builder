import { z } from 'zod';
import { fail, handleAsUser, ok, parseBody } from '@/lib/api';
import { removeRedis, saveRedis, servicesView, testRedis } from '@/lib/services';
import { findStore } from '@/lib/stores';

const schema = z.object({
  action: z.enum(['test', 'save']),
  // 'shared': this server's Redis, on a database number the builder assigns; 'external': `url`.
  mode: z.enum(['shared', 'external']).default('external'),
  // Empty keeps the saved connection string.
  url: z.string().max(2048).optional(),
  cache: z.boolean().default(false),
  // Copy the keys in the shop's current Redis to the new one.
  copy: z.boolean().default(false),
});

/** Tests, or tests and saves, the shop's Redis. */
export function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    if (!store) return fail('Store not found.', 404);
    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;

    const check =
      body.data.action === 'save'
        ? await saveRedis(store, body.data.mode, body.data.url, body.data.cache, body.data.copy)
        : await testRedis(store, body.data.mode, body.data.url);
    return ok({ check, services: await servicesView(store.id) });
  });
}

export function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    if (!store) return fail('Store not found.', 404);
    await removeRedis(store);
    return ok({ services: await servicesView(store.id) });
  });
}
