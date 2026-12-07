import { z } from 'zod';
import { fail, handleAsUser, ok, parseBody } from '@/lib/api';
import { encrypt } from '@/lib/crypto';
import { insertDatabaseServer, listDatabaseServers } from '@/lib/database-servers';
import { checkDatabaseServer } from '@/lib/provision/database';
import { isBackendRegion } from '@/lib/regions';

const schema = z.object({
  name: z.string().trim().min(2, 'Give the server a name the team will recognise.').max(40),
  databaseUrl: z.string().trim().min(1, 'Paste the connection string.'),
  caCert: z.string().optional(),
  region: z.string().refine(isBackendRegion, 'Choose one of the listed regions.'),
});

export function GET() {
  return handleAsUser(async () => ok(await listDatabaseServers()));
}

/** Saves a database server after checking it is reachable and may create databases. */
export function POST(request: Request) {
  return handleAsUser(async (user) => {
    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;
    const input = body.data;
    const caCert = input.caCert?.trim() || null;

    const check = await checkDatabaseServer(input.databaseUrl, caCert);
    if (!check.ok) return fail(check.error ?? 'The server check failed.');

    const saved = await insertDatabaseServer({
      name: input.name,
      urlEnc: encrypt(input.databaseUrl),
      caCert,
      region: input.region,
      createdBy: user.id,
    });
    if (!saved) return fail('A server with that name is already saved.', 409);
    return ok(await listDatabaseServers(), 201);
  });
}
