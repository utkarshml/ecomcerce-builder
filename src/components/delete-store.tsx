'use client';

import { LoaderCircle, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '@/lib/client';
import type { TeardownProgress } from '@/lib/provision/manage';
import { Button, Card, Input, Notice } from './ui';

/**
 * Deletes a store after the owner types its address back. Removing the container takes
 * a little while on Cloud Run, so the component keeps calling the server until
 * everything is gone, then returns to the store list.
 */
export function DeleteStore({
  storeId,
  slug,
  deleting,
  onStarted,
}: {
  storeId: string;
  slug: string;
  deleting: boolean;
  /** Called once the server has accepted the deletion, so the page can put its other controls away. */
  onStarted?: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [working, setWorking] = useState(deleting);
  const [remaining, setRemaining] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const cancelled = useRef(false);

  const proceed = useCallback(
    async (confirm?: string) => {
      setWorking(true);
      setError(null);
      try {
        for (;;) {
          const progress = await api<TeardownProgress>(`/api/stores/${storeId}/teardown`, {
            body: { confirm },
          });
          if (cancelled.current) return;
          onStarted?.();
          if (progress.done) {
            router.push('/stores');
            router.refresh();
            return;
          }
          setRemaining(progress.remaining);
          await new Promise((resolve) => setTimeout(resolve, 3000));
          if (cancelled.current) return;
        }
      } catch (caught) {
        if (cancelled.current) return;
        setError(errorMessage(caught));
        setWorking(false);
      }
    },
    [router, storeId, onStarted],
  );

  // A deletion that was already under way (page reloaded, or started elsewhere) continues by itself.
  useEffect(() => {
    cancelled.current = false;
    if (deleting) void proceed();
    return () => {
      cancelled.current = true;
    };
  }, [deleting, proceed]);

  return (
    <Card className="border-red-200">
      <h2 className="text-base font-semibold text-red-800">Delete this store</h2>
      <p className="mt-1 text-sm leading-6 text-zinc-600">
        Removes the backend container, its setup job, its saved credentials and the storefront. Your
        database is not touched: products, customers and orders stay in it.
      </p>

      {working ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-zinc-700">
          <LoaderCircle className="size-4 animate-spin" aria-hidden />
          {remaining.length > 0 ? `Removing the ${remaining.join(' and the ')}…` : 'Deleting…'}
        </p>
      ) : open ? (
        <form
          className="mt-4 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void proceed(typed.trim());
          }}
        >
          <label className="block text-sm text-zinc-700">
            Type <span className="font-mono font-medium">{slug}</span> to confirm.
            <Input
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              className="mt-1.5 block max-w-xs font-mono"
              autoFocus
              spellCheck={false}
            />
          </label>
          <div className="flex items-center gap-3">
            <Button
              type="submit"
              disabled={typed.trim() !== slug}
              className="bg-red-600 hover:bg-red-500 disabled:bg-red-300"
            >
              <Trash2 className="size-4" aria-hidden />
              Delete store
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setOpen(false);
                setTyped('');
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <Button
          variant="secondary"
          onClick={() => setOpen(true)}
          className="mt-4 border-red-300 text-red-700 hover:bg-red-50"
        >
          <Trash2 className="size-4" aria-hidden />
          Delete store…
        </Button>
      )}

      {error ? (
        <div className="mt-4">
          <Notice tone="error">{error}</Notice>
        </div>
      ) : null}
    </Card>
  );
}
