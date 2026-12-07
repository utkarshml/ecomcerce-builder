'use client';

import { Globe, LoaderCircle, PackagePlus } from 'lucide-react';
import { useState } from 'react';
import { api, errorMessage } from '@/lib/client';
import type { StoreView } from '@/lib/stores';
import { Button, Card, Notice } from './ui';

/** Loads the selling regions, or the demo catalog, into a running shop. */
export function CatalogPanel({
  store,
  onStarted,
}: {
  store: StoreView;
  onStarted: (store: StoreView) => void;
}) {
  const [pending, setPending] = useState<'markets' | 'demo' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load(mode: 'markets' | 'demo') {
    setPending(mode);
    setError(null);
    try {
      onStarted(await api<StoreView>(`/api/stores/${store.id}/catalog`, { body: { mode } }));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setPending(null);
    }
  }

  return (
    <Card>
      <h2 className="text-base font-semibold">Regions and catalog</h2>
      <p className="mt-1 text-sm leading-6 text-zinc-500">
        Products only show in a region with a price in its currency, and the theme&apos;s home page
        shows products by category and collection. Loading the selling regions adds Europe, North
        America, India, Australia and the Middle East (EUR, USD, INR, AUD, AED) with shipping and
        taxes, the theme&apos;s categories and collections, and prices for the existing products in
        every currency. It only adds, never removes.
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Button variant="secondary" onClick={() => load('markets')} disabled={pending !== null}>
          {pending === 'markets' ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden />
          ) : (
            <Globe className="size-4" aria-hidden />
          )}
          Load selling regions
        </Button>
        <Button variant="secondary" onClick={() => load('demo')} disabled={pending !== null}>
          {pending === 'demo' ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden />
          ) : (
            <PackagePlus className="size-4" aria-hidden />
          )}
          Load regions and demo products
        </Button>
      </div>
      <p className="mt-3 text-xs leading-5 text-zinc-500">
        Demo products, customers and reviews are made up. Use them for previews, not in a shop that
        is selling for real.
      </p>
      {error ? (
        <div className="mt-3">
          <Notice tone="error">{error}</Notice>
        </div>
      ) : null}
    </Card>
  );
}
