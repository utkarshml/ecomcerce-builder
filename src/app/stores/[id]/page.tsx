import { notFound } from 'next/navigation';
import { StoreProgress } from '@/components/store-progress';
import { requireUser } from '@/lib/auth';
import { loadStoreView } from '@/lib/stores';
import { getStoreTheme } from '@/lib/themes';

export const metadata = { title: 'Store · Store Builder' };

export default async function StorePage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const { id } = await params;
  const store = await loadStoreView(id);
  if (!store) notFound();

  return (
    <StoreProgress initial={store} themeName={getStoreTheme(store.theme)?.name ?? store.theme} />
  );
}
