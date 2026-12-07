import { z } from 'zod';
import { fail, handleAsUser, ok, parseBody } from '@/lib/api';
import { deployVersions, StoreActionError } from '@/lib/provision/engine';

// `null` (sent as "default") means the default source: the reference image / the Git branch.
const releaseId = z
  .union([z.literal('default'), z.uuid()])
  .transform((value) => (value === 'default' ? null : value));

const schema = z.object({
  backendReleaseId: releaseId.optional(),
  storefrontReleaseId: releaseId.optional(),
});

/** Deploys other releases to the shop; the store page then shows the steps. */
export function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;
    try {
      const store = await deployVersions(id, body.data);
      return store ? ok(store) : fail('Store not found.', 404);
    } catch (error) {
      if (error instanceof StoreActionError) return fail(error.message, 409);
      throw error;
    }
  });
}
