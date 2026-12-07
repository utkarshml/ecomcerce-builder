import { z } from 'zod';
import { fail, handleAsUser, ok, parseBody } from '@/lib/api';
import { teardownStore } from '@/lib/provision/manage';
import { findStore } from '@/lib/stores';

const schema = z.object({ confirm: z.string().optional() });

export const maxDuration = 60;

/**
 * Deletes a store: its backend container, setup job, secrets and storefront project.
 * The page calls this repeatedly until `done` is true. Starting a deletion needs the
 * store's address typed back as confirmation; continuing one that has started does not.
 */
export function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    // Gone already: a repeated call after the last step, which is the outcome asked for.
    if (!store) return ok({ done: true, remaining: [] });

    if (store.status !== 'deleting') {
      const body = await parseBody(request, schema);
      if ('response' in body) return body.response;
      if (body.data.confirm !== store.slug)
        return fail(`Type the store address "${store.slug}" to confirm the deletion.`);
    }
    return ok(await teardownStore(store));
  });
}
