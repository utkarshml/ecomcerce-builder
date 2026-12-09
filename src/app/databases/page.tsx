import { DatabaseServers } from '@/components/database-servers';
import { requireUser } from '@/lib/auth';
import { listDatabaseServers } from '@/lib/database-servers';
import { BACKEND_REGIONS, isBackendRegion } from '@/lib/regions';
import { server } from '@/lib/settings';

export const metadata = { title: 'Databases · Store Builder' };

export default async function DatabasesPage() {
  await requireUser();
  const preferredRegion = server.defaultRegion();

  return (
    <div>
      <h1 className="text-2xl font-semibold">Databases</h1>
      <p className="mt-1 mb-6 text-sm leading-6 text-zinc-500">
        The PostgreSQL servers your team runs shops on. Save a server once; when you create a shop
        you pick it by name and the builder creates that shop&apos;s own database on it.
      </p>
      <DatabaseServers
        initial={await listDatabaseServers()}
        regions={BACKEND_REGIONS.map((region) => ({ ...region }))}
        defaultRegion={isBackendRegion(preferredRegion) ? preferredRegion : BACKEND_REGIONS[0].id}
      />
    </div>
  );
}
