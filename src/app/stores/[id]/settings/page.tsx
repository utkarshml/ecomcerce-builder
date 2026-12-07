import { notFound } from 'next/navigation';
import { StoreSettingsForm } from '@/components/store-settings-form';
import { requireUser } from '@/lib/auth';
import { bucketConfig } from '@/lib/services';
import { currentSettings, SOCIAL_NETWORKS } from '@/lib/store-settings';
import { findStore } from '@/lib/stores';

export const metadata = { title: 'Settings · Store Builder' };

export default async function SettingsPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const { id } = await params;
  const store = await findStore(id);
  if (!store) notFound();

  return (
    <StoreSettingsForm
      storeId={store.id}
      initial={currentSettings(store)}
      networks={SOCIAL_NETWORKS}
      bucketConnected={Boolean(await bucketConfig(store.id))}
      canRedeploy={store.status === 'ready' && Boolean(store.storefront_url)}
    />
  );
}
