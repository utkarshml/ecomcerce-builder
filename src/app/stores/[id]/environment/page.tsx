import { notFound } from 'next/navigation';
import { EnvironmentPage } from '@/components/environment-page';
import { requireUser } from '@/lib/auth';
import { envView } from '@/lib/env';
import { servicesView } from '@/lib/services';
import { findStore } from '@/lib/stores';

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

  const [services, env] = await Promise.all([servicesView(store.id), envView(store.id)]);
  const setupDone =
    store.status === 'ready' || (store.status === 'failed' && Boolean(store.backend_url));
  return <EnvironmentPage storeId={store.id} services={services} env={env} canApply={setupDone} />;
}
