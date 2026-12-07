'use client';

import {
  Check,
  Circle,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  LoaderCircle,
  RefreshCw,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/client';
import type { StoreView } from '@/lib/stores';
import { BackendPanel } from './backend-panel';
import { CatalogPanel } from './catalog-panel';
import { DeleteStore } from './delete-store';
import { DomainPanel } from './domain-panel';
import { Button, Card, Notice, StatusBadge, cx } from './ui';

/**
 * The store page. While the store is being set up, this component is also what moves
 * the setup forward: each call to `/advance` runs or checks one step on the server.
 */
export function StoreProgress({ initial, themeName }: { initial: StoreView; themeName: string }) {
  const [store, setStore] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    if (store.status !== 'provisioning') return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      try {
        const next = await api<StoreView>(`/api/stores/${store.id}/advance`, { method: 'POST' });
        if (cancelled) return;
        setError(null);
        setStore(next);
        if (next.status === 'provisioning') {
          // Work in progress elsewhere is polled gently; a finished step moves straight on.
          timer = setTimeout(
            tick,
            next.steps.some((step) => step.status === 'running') ? 3000 : 300,
          );
        }
      } catch (caught) {
        if (cancelled) return;
        setError(errorMessage(caught));
        timer = setTimeout(tick, 6000);
      }
    };
    tick();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [store.id, store.status]);

  async function retry() {
    setRetrying(true);
    setError(null);
    try {
      setStore(await api<StoreView>(`/api/stores/${store.id}/retry`, { method: 'POST' }));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRetrying(false);
    }
  }

  /** Builds the storefront again from the latest code; the steps above then show the progress. */
  async function redeploy() {
    setRetrying(true);
    setError(null);
    try {
      setStore(await api<StoreView>(`/api/stores/${store.id}/redeploy`, { method: 'POST' }));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRetrying(false);
    }
  }

  const finished = store.steps.filter((step) => step.status === 'done').length;
  const deleting = store.status === 'deleting';
  const markDeleting = useCallback(
    () =>
      setStore((current) =>
        current.status === 'deleting' ? current : { ...current, status: 'deleting' },
      ),
    [],
  );

  return (
    <div className="space-y-6">
      {deleting ? null : (
        <>
          {store.backendUrl ? <StoreLinks store={store} /> : null}
          {store.backendUrl ? <BackendPanel storeId={store.id} /> : null}
          {store.status === 'ready' ? <CatalogPanel store={store} onStarted={setStore} /> : null}

          <Card>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold">Setup and deploys</h2>
                <StatusBadge status={store.status} />
              </div>
              <span className="text-sm text-zinc-500">
                {finished} of {store.steps.length} steps done · {themeName} theme
              </span>
            </div>
            <ol className="mt-4 space-y-1">
              {store.steps.map((step) => (
                <li key={step.key} className="flex gap-3 rounded-lg px-2 py-2.5">
                  <StepIcon status={step.status} />
                  <div className="min-w-0">
                    <p
                      className={cx(
                        'text-sm font-medium',
                        step.status === 'pending' ? 'text-zinc-500' : 'text-zinc-900',
                      )}
                    >
                      {step.title}
                    </p>
                    <p
                      className={cx(
                        'mt-0.5 text-sm leading-6 break-words',
                        step.status === 'failed' ? 'text-red-700' : 'text-zinc-500',
                      )}
                    >
                      {step.detail ?? step.description}
                    </p>
                  </div>
                </li>
              ))}
            </ol>

            {store.status === 'failed' ? (
              <div className="mt-4 flex items-center gap-3 border-t border-zinc-200 pt-4">
                <Button onClick={retry} disabled={retrying}>
                  <RefreshCw className={cx('size-4', retrying && 'animate-spin')} aria-hidden />
                  Retry the failed step
                </Button>
                <span className="text-sm text-zinc-500">Finished steps are kept.</span>
              </div>
            ) : null}
            {store.status === 'ready' && store.storefrontUrl ? (
              <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-zinc-200 pt-4">
                <Button variant="secondary" onClick={redeploy} disabled={retrying}>
                  <RefreshCw className={cx('size-4', retrying && 'animate-spin')} aria-hidden />
                  Redeploy storefront
                </Button>
                <span className="text-sm text-zinc-500">
                  Builds the storefront again from the latest pushed code. The backend and its data
                  are not touched.
                </span>
              </div>
            ) : null}
            {store.status === 'provisioning' ? (
              <p className="mt-4 border-t border-zinc-200 pt-4 text-sm text-zinc-500">
                Keep this page open while the store is set up.
              </p>
            ) : null}
            {error ? (
              <div className="mt-4">
                <Notice tone="error">{error}</Notice>
              </div>
            ) : null}
          </Card>

          {store.storefrontUrl ? (
            <DomainPanel
              storeId={store.id}
              storefrontUrl={store.storefrontUrl}
              initialDomain={store.customDomain}
            />
          ) : null}
        </>
      )}

      <DeleteStore
        storeId={store.id}
        slug={store.slug}
        deleting={deleting}
        onStarted={markDeleting}
      />
    </div>
  );
}

function StepIcon({ status }: { status: StoreView['steps'][number]['status'] }) {
  const base = 'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full';
  if (status === 'done') {
    return (
      <span className={cx(base, 'bg-emerald-100 text-emerald-700')}>
        <Check className="size-4" aria-label="Done" />
      </span>
    );
  }
  if (status === 'running') {
    return (
      <span className={cx(base, 'bg-indigo-100 text-indigo-700')}>
        <LoaderCircle className="size-4 animate-spin" aria-label="In progress" />
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className={cx(base, 'bg-red-100 text-red-700')}>
        <X className="size-4" aria-label="Failed" />
      </span>
    );
  }
  return (
    <span className={cx(base, 'text-zinc-300')}>
      <Circle className="size-4" aria-label="Waiting" />
    </span>
  );
}

function StoreLinks({ store }: { store: StoreView }) {
  const [showPassword, setShowPassword] = useState(false);

  return (
    <Card>
      <h2 className="text-base font-semibold">Handover details</h2>
      <p className="mt-1 text-sm leading-6 text-zinc-500">
        What the shop owner needs to run their shop.
      </p>
      <dl className="mt-4 divide-y divide-zinc-200 text-sm">
        {store.storefrontUrl ? <LinkRow label="Storefront" href={store.storefrontUrl} /> : null}
        {store.adminUrl ? <LinkRow label="Admin" href={store.adminUrl} /> : null}
        {store.adminEmail ? <ValueRow label="Admin email" value={store.adminEmail} /> : null}
        {store.adminPassword ? (
          <div className="flex items-center justify-between gap-4 py-2.5">
            <dt className="text-zinc-500">Admin password</dt>
            <dd className="flex items-center gap-1">
              <code className="font-mono text-xs">
                {showPassword ? store.adminPassword : '••••••••••••'}
              </code>
              <IconButton
                label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((shown) => !shown)}
              >
                {showPassword ? (
                  <EyeOff className="size-4" aria-hidden />
                ) : (
                  <Eye className="size-4" aria-hidden />
                )}
              </IconButton>
              <CopyButton value={store.adminPassword} />
            </dd>
          </div>
        ) : null}
        {store.backendUrl ? <ValueRow label="Backend URL" value={store.backendUrl} mono /> : null}
        {store.publishableKey ? (
          <ValueRow label="Publishable key" value={store.publishableKey} mono />
        ) : null}
      </dl>
      {store.adminPassword ? (
        <p className="mt-3 text-xs leading-5 text-zinc-500">
          Ask the owner to change this password after their first sign-in (Admin → Settings →
          Profile).
        </p>
      ) : null}
    </Card>
  );
}

function LinkRow({ label, href }: { label: string; href: string }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <dt className="text-zinc-500">{label}</dt>
      <dd className="min-w-0">
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="inline-flex max-w-full items-center gap-1.5 font-medium text-indigo-600 hover:underline"
        >
          <span className="truncate">{href.replace(/^https?:\/\//, '')}</span>
          <ExternalLink className="size-3.5 shrink-0" aria-hidden />
        </a>
      </dd>
    </div>
  );
}

function ValueRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <dt className="shrink-0 text-zinc-500">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1">
        <span className={cx('truncate', mono && 'font-mono text-xs')}>{value}</span>
        <CopyButton value={value} />
      </dd>
    </div>
  );
}

function IconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
    >
      {children}
    </button>
  );
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be denied; the value stays visible to copy by hand.
    }
  }

  return (
    <IconButton label={copied ? 'Copied' : 'Copy'} onClick={copy}>
      {copied ? (
        <Check className="size-4 text-emerald-600" aria-hidden />
      ) : (
        <Copy className="size-4" aria-hidden />
      )}
    </IconButton>
  );
}
