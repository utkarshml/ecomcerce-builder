import { z } from 'zod';
import { fail, handleAsUser, ok, parseBody } from '@/lib/api';
import { findDatabaseServer, serverUrl, shopDatabaseName } from '@/lib/database-servers';
import {
  checkDatabase,
  checkDatabaseServer,
  databaseExists,
  type DatabaseCheck,
} from '@/lib/provision/database';

const schema = z.object({
  // A saved server plus the shop's address…
  serverId: z.string().optional(),
  slug: z.string().optional(),
  // …or a pasted connection string.
  databaseUrl: z.string().optional(),
  caCert: z.string().optional(),
});

/** The wizard's "Test connection" button. */
export function POST(request: Request) {
  return handleAsUser(async () => {
    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;
    const input = body.data;

    if (input.serverId) {
      const server = await findDatabaseServer(input.serverId);
      if (!server) return fail('That database server is no longer saved.', 404);
      if (!input.slug || !/^[a-z][a-z0-9-]{1,28}[a-z0-9]$/.test(input.slug))
        return fail('Enter the store address first; the database is named after it.');

      const check = await checkDatabaseServer(serverUrl(server), server.ca_cert);
      if (!check.ok) return ok(check);
      const name = shopDatabaseName(input.slug);
      const exists = await databaseExists(serverUrl(server), server.ca_cert, name);
      const result: DatabaseCheck = {
        ...check,
        database: name,
        tables: undefined,
        willCreate: !exists,
        warnings: exists
          ? [
              `A database named "${name}" is already on ${server.name}. It will be used as it is, and its data is kept.`,
            ]
          : [],
      };
      return ok(result);
    }

    if (!input.databaseUrl?.trim()) return fail('Paste the database connection string.');
    return ok(await checkDatabase(input.databaseUrl, input.caCert));
  });
}
