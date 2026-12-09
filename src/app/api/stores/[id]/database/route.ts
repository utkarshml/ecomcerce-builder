import { z } from 'zod';
import { fail, handleAsUser, ok, parseBody } from '@/lib/api';
import {
  moveDatabase,
  resolveDatabaseTarget,
  runMigrations,
  StoreActionError,
} from '@/lib/provision/engine';
import { findStore } from '@/lib/stores';

const target = z.object({
  serverId: z.string().optional(),
  url: z.string().max(4096).optional(),
  caCert: z.string().max(20_000).optional(),
});

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('test'), target }),
  z.object({ action: z.literal('move'), target, copy: z.boolean() }),
  z.object({ action: z.literal('migrate') }),
]);

/**
 * The shop's database: test another database, move the shop to it (copying its data or
 * not), or run the migrations again. Moving and migrating are then followed on the store page.
 */
export function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    if (!store) return fail('Store not found.', 404);
    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;
    const input = body.data;

    try {
      if (input.action === 'test') {
        const resolved = await resolveDatabaseTarget(store, input.target);
        if (!resolved.ok) return ok({ ok: false, error: resolved.error });
        const state = resolved.willCreate
          ? 'does not exist yet and will be created'
          : resolved.hasMedusaSchema
            ? `already holds shop data (${resolved.tables} tables)`
            : resolved.tables
              ? `has ${resolved.tables} tables that are not a shop`
              : 'is empty';
        return ok({
          ok: true,
          label: resolved.label,
          empty: resolved.tables === 0,
          hasShopData: resolved.hasMedusaSchema,
          message: `The ${resolved.label} ${state}.`,
        });
      }
      const view =
        input.action === 'move'
          ? await moveDatabase(id, input.target, input.copy)
          : await runMigrations(id);
      return view ? ok(view) : fail('Store not found.', 404);
    } catch (error) {
      if (error instanceof StoreActionError) return fail(error.message, 409);
      throw error;
    }
  });
}
