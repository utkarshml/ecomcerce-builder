import { z } from 'zod';
import { fail, handleAsUser, ok, parseBody } from '@/lib/api';
import { ActionNotPossible, backendStatus, controlBackend } from '@/lib/provision/manage';
import { findStore } from '@/lib/stores';

const schema = z.object({
  action: z.enum(['pause', 'resume', 'restart'], 'Choose pause, resume or restart.'),
});

/**
 * The state of the store's backend container, as Docker reports it right now.
 * `?probe=1` also checks that the store answers; the page uses it while waiting for a
 * container to start (it wakes a sleeping container, so it is not the default).
 */
export function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    if (!store) return fail('Store not found.', 404);
    const probe = new URL(request.url).searchParams.get('probe') === '1';
    return ok(await backendStatus(store, { probe }));
  });
}

// An action waits for the container to finish the change (up to 40 seconds).
export const maxDuration = 60;

/** Pause, resume or restart the store's backend container. */
export function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    if (!store) return fail('Store not found.', 404);
    if (store.status === 'deleting') return fail('This store is being deleted.', 409);

    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;
    try {
      return ok(await controlBackend(store, body.data.action));
    } catch (error) {
      if (error instanceof ActionNotPossible) return fail(error.message, 409);
      throw error;
    }
  });
}
