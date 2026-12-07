import { fail, handleAsUser, ok } from '@/lib/api';
import { retryStore } from '@/lib/provision/engine';

/** Restarts the step that failed; finished steps are kept. */
export function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await retryStore(id);
    return store ? ok(store) : fail('Store not found.', 404);
  });
}
