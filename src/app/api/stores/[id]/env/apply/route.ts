import { z } from 'zod';
import { fail, handleAsUser, ok, parseBody } from '@/lib/api';
import { applyBackendEnv, redeployStorefront, StoreActionError } from '@/lib/provision/engine';

const schema = z.object({ target: z.enum(['backend', 'storefront']) });

/** Restarts the backend, or redeploys the storefront, so saved variables take effect. */
export function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;
    try {
      const store =
        body.data.target === 'backend' ? await applyBackendEnv(id) : await redeployStorefront(id);
      return store ? ok(store) : fail('Store not found.', 404);
    } catch (error) {
      if (error instanceof StoreActionError) return fail(error.message, 409);
      throw error;
    }
  });
}
