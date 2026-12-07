import { fail, handleAsUser, ok } from '@/lib/api';
import { advanceStore } from '@/lib/provision/engine';

// A tick only starts or checks work that runs elsewhere, but leave room for slow API calls.
export const maxDuration = 60;

/** Moves the store's setup forward by one step tick and returns its new state. */
export function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await advanceStore(id);
    return store ? ok(store) : fail('Store not found.', 404);
  });
}
