import { handleAsUser, ok } from '@/lib/api';
import { deleteDatabaseServer, listDatabaseServers } from '@/lib/database-servers';

/**
 * Forgets a saved server. Nothing on the server itself is touched, and shops already
 * created on it keep working because each one has its own saved connection.
 */
export function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    if (/^[0-9a-f-]{36}$/i.test(id)) await deleteDatabaseServer(id);
    return ok(await listDatabaseServers());
  });
}
