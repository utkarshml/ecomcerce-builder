import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { StoreTabs } from '@/components/store-tabs';
import { requireUser } from '@/lib/auth';
import { loadStoreView } from '@/lib/stores';
import { getStoreTheme } from '@/lib/themes';

/** Header and tabs shared by a store's Overview, Versions, Settings and Environment pages. */
export default async function StoreLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  await requireUser();
  const { id } = await params;
  const store = await loadStoreView(id);
  if (!store) notFound();

  return (
    <div>
      <Link
        href="/stores"
        className="inline-flex items-center gap-1.5 text-sm text-zinc-500 hover:text-zinc-900"
      >
        <ArrowLeft className="size-4" aria-hidden />
        All stores
      </Link>
      <h1 className="mt-3 text-2xl font-semibold">{store.name}</h1>
      <p className="mt-1 text-sm leading-6 text-zinc-500">
        {getStoreTheme(store.theme)?.name ?? store.theme} theme · backend{' '}
        {store.backendRelease ? `release ${store.backendRelease.version}` : 'from the main image'} ·
        storefront{' '}
        {store.storefrontRelease ? `release ${store.storefrontRelease.version}` : 'from Git'} ·{' '}
        {store.region} · database <span className="font-mono text-xs">{store.databaseName}</span> at{' '}
        {store.databaseHost}
        {store.createdBy ? ` · set up by ${store.createdBy}` : ''}
      </p>
      <StoreTabs storeId={store.id} />
      <div className="mt-6">{children}</div>
    </div>
  );
}
