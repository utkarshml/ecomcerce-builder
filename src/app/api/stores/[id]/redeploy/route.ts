import { fail, handleAsUser, ok } from '@/lib/api';
import { redeployStorefront } from '@/lib/provision/engine';

/** Builds the store's storefront again from the latest code; the store page then follows the steps. */
export function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    try {
      const store = await redeployStorefront(id);
      return store ? ok(store) : fail('Store not found.', 404);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error), 409);
    }
  });
}
