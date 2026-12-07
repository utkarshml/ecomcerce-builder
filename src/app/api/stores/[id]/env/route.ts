import { z } from 'zod';
import { fail, handleAsUser, ok, parseBody } from '@/lib/api';
import { envView, replaceCustomEnv, storefrontOwnEnv } from '@/lib/env';
import * as vercel from '@/lib/provision/vercel';
import { findStore } from '@/lib/stores';

const schema = z.object({
  target: z.enum(['backend', 'storefront']),
  variables: z
    .array(
      z.object({
        name: z.string().trim(),
        // Left out for a secret that keeps its saved value.
        value: z.string().max(16_384).optional(),
        secret: z.boolean(),
      }),
    )
    .max(100),
});

export function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    if (!store) return fail('Store not found.', 404);
    return ok(await envView(store.id));
  });
}

/**
 * Replaces the shop's own variables for the backend or the storefront. They take effect
 * on the next backend restart or storefront deploy; storefront values are also written
 * to the Vercel project straight away.
 */
export function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    if (!store) return fail('Store not found.', 404);
    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;

    let removed: string[];
    try {
      removed = await replaceCustomEnv(store, body.data.target, body.data.variables);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
    if (body.data.target === 'storefront' && store.vercel_project_id) {
      await vercel.setProjectEnv(store.vercel_project_id, await storefrontOwnEnv(store.id));
      await vercel.deleteProjectEnv(store.vercel_project_id, removed);
    }
    return ok(await envView(store.id));
  });
}
