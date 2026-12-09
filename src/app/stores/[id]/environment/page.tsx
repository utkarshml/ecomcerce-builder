import { notFound } from 'next/navigation';
import { EnvironmentPage } from '@/components/environment-page';
import { requireUser } from '@/lib/auth';
import { envView } from '@/lib/env';
import { findDatabaseServer, listDatabaseServers } from '@/lib/database-servers';
import { servicesView } from '@/lib/services';
import { databaseLocation, findStore } from '@/lib/stores';

export const metadata = { title: 'Environment · Store Builder' };

export default async function StoreEnvironmentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireUser();
  const { id } = await params;
  const store = await findStore(id);
  if (!store) notFound();

  const [services, env, servers, server] = await Promise.all([
    servicesView(store.id),
    envView(store.id),
    listDatabaseServers(),
    store.database_server_id ? findDatabaseServer(store.database_server_id) : null,
  ]);
  const database = {
    ...databaseLocation(store),
    serverId: server?.id ?? null,
    serverName: server?.name ?? null,
  };
  const setupDone =
    store.status === 'ready' || (store.status === 'failed' && Boolean(store.backend_url));
  return (
    <EnvironmentPage
      storeId={store.id}
      services={services}
      env={env}
      database={database}
      servers={servers.map(({ id, name, host }) => ({ id, name, host }))}
      canApply={setupDone && store.status !== 'provisioning'}
    />
  );
}
