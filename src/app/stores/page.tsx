import Link from 'next/link';
import { Plus } from 'lucide-react';
import { Card, StatusBadge } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { listStores } from '@/lib/stores';
import { getStoreTheme } from '@/lib/themes';

export const metadata = { title: 'Stores · Store Builder' };

const NEW_STORE_LINK =
  'inline-flex h-10 items-center gap-2 rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-500';

export default async function StoresPage() {
  await requireUser();
  const stores = await listStores();

  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Stores</h1>
        {stores.length > 0 ? (
          <Link href="/stores/new" className={NEW_STORE_LINK}>
            <Plus className="size-4" aria-hidden />
            Create store
          </Link>
        ) : null}
      </div>

      {stores.length === 0 ? (
        <Card className="mt-6 text-center">
          <h2 className="text-lg font-semibold">Set up the first shop</h2>
          <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-zinc-500">
            Enter the client&apos;s details and domain, pick a theme and a database. The builder
            then starts the shop&apos;s backend and publishes its storefront.
          </p>
          <Link href="/stores/new" className={`${NEW_STORE_LINK} mt-5`}>
            <Plus className="size-4" aria-hidden />
            Create store
          </Link>
        </Card>
      ) : (
        <ul className="mt-6 space-y-3">
          {stores.map((store) => (
            <li key={store.id}>
              <Link
                href={`/stores/${store.id}`}
                className="block rounded-xl border border-zinc-200 bg-white p-5 shadow-xs transition-colors hover:border-zinc-400"
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{store.name}</p>
                    <p className="mt-1 truncate text-sm text-zinc-500">
                      {getStoreTheme(store.theme)?.name ?? store.theme} theme ·{' '}
                      {store.custom_domain ??
                        store.storefront_url?.replace(/^https?:\/\//, '') ??
                        store.slug}
                      {store.created_by_email ? ` · set up by ${store.created_by_email}` : ''}
                    </p>
                  </div>
                  {/* A paused store keeps its setup state; what matters in the list is that it is switched off. */}
                  <StatusBadge
                    status={
                      store.paused && (store.status === 'ready' || store.status === 'failed')
                        ? 'paused'
                        : store.status
                    }
                  />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
