import { z } from 'zod';
import { fail, handleAsUser, ok, parseBody } from '@/lib/api';
import { loadCatalog, StoreActionError } from '@/lib/provision/engine';

const schema = z.object({ mode: z.enum(['markets', 'demo']) });

/** Loads the selling regions, or the demo catalog, into a running shop; the overview shows the step. */
export function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;
    try {
      const store = await loadCatalog(id, body.data.mode);
      return store ? ok(store) : fail('Store not found.', 404);
    } catch (error) {
      if (error instanceof StoreActionError) return fail(error.message, 409);
      throw error;
    }
  });
}
