'use client';

import { ExternalLink, LoaderCircle, Pause, Play, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/client';
import type { BackendAction, BackendState, BackendStatus } from '@/lib/provision/manage';
import { Button, Card, Notice, cx } from './ui';

const STATE_LABELS: Record<BackendState, string> = {
  running: 'Running',
  paused: 'Paused',
  updating: 'Updating',
  error: 'Not healthy',
  missing: 'Not found',
};

const STATE_TONES: Record<BackendState, string> = {
  running: 'bg-emerald-100 text-emerald-800',
  paused: 'bg-amber-100 text-amber-900',
  updating: 'bg-indigo-100 text-indigo-800',
  error: 'bg-red-100 text-red-800',
  missing: 'bg-zinc-200 text-zinc-700',
};

const STATE_TEXT: Record<BackendState, string> = {
  running:
    'The store is answering requests. The container sleeps when nobody visits and wakes on the next request.',
  paused:
    'The store is switched off: its API and admin answer with an error and no container runs. All data is kept.',
  updating: 'The change is being applied. Starting a container can take up to half a minute.',
  error: 'Cloud Run could not start the container.',
  missing: 'There is no backend container for this store on Cloud Run.',
};

/** Shows the live state of a store's backend container and lets the owner pause, resume or restart it. */
export function BackendPanel({ storeId }: { storeId: string }) {
  const [status, setStatus] = useState<BackendStatus | null>(null);
  const [pending, setPending] = useState<BackendAction | null>(null);
  /** Set after a resume or restart, until the store is seen answering again. */
  const [awaitingStart, setAwaitingStart] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(
    async (probe: boolean) => {
      try {
        const next = await api<BackendStatus>(
          `/api/stores/${storeId}/backend${probe ? '?probe=1' : ''}`,
        );
        setStatus(next);
        setError(null);
        if (next.state !== 'updating') setAwaitingStart(false);
      } catch (caught) {
        setError(errorMessage(caught));
      }
    },
    [storeId],
  );

  // Showing the page must not wake a sleeping container, so the first look does not probe.
  useEffect(() => {
    void refresh(false);
  }, [refresh]);

  // A change takes a while to land; keep looking until it has.
  useEffect(() => {
    if (status?.state !== 'updating') return;
    const timer = setTimeout(() => void refresh(awaitingStart), 3000);
    return () => clearTimeout(timer);
  }, [status, awaitingStart, refresh]);

  async function run(action: BackendAction) {
    setPending(action);
    setError(null);
    try {
      const next = await api<BackendStatus>(`/api/stores/${storeId}/backend`, { body: { action } });
      setAwaitingStart(action !== 'pause' && next.state === 'updating');
      setStatus(next);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setPending(null);
    }
  }

  const busy = pending !== null || status?.state === 'updating';
  const spinner = <LoaderCircle className="size-4 animate-spin" aria-hidden />;

  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">Backend container</h2>
        {status ? (
          <span
            className={cx(
              'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium',
              STATE_TONES[status.state],
            )}
          >
            {status.state === 'updating' ? (
              <LoaderCircle className="size-3 animate-spin" aria-hidden />
            ) : null}
            {STATE_LABELS[status.state]}
          </span>
        ) : null}
      </div>

      {status ? (
        <>
          <p className="mt-2 text-sm leading-6 text-zinc-600">{STATE_TEXT[status.state]}</p>
          {status.message ? (
            <p className="mt-2 text-sm leading-6 break-words text-red-700">{status.message}</p>
          ) : null}

          {status.state !== 'missing' ? (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              {status.state === 'paused' ? (
                <Button onClick={() => run('resume')} disabled={busy}>
                  {pending === 'resume' ? spinner : <Play className="size-4" aria-hidden />}
                  Resume
                </Button>
              ) : (
                <Button variant="secondary" onClick={() => run('pause')} disabled={busy}>
                  {pending === 'pause' ? spinner : <Pause className="size-4" aria-hidden />}
                  Pause
                </Button>
              )}
              <Button
                variant="secondary"
                onClick={() => run('restart')}
                disabled={busy || status.state === 'paused'}
              >
                {pending === 'restart' ? spinner : <RotateCw className="size-4" aria-hidden />}
                Restart
              </Button>
              <a
                href={status.logsUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-sm font-medium text-indigo-600 hover:underline"
              >
                Logs on Google Cloud
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            </div>
          ) : null}

          {status.revision ? (
            <p className="mt-3 text-xs text-zinc-500">
              Revision <span className="font-mono">{status.revision}</span>
              {status.updatedAt
                ? ` · last changed ${new Date(status.updatedAt).toLocaleString()}`
                : ''}
            </p>
          ) : null}
        </>
      ) : error ? null : (
        <p className="mt-2 flex items-center gap-2 text-sm text-zinc-500">
          {spinner}
          Checking the container…
        </p>
      )}

      {error ? (
        <div className="mt-4">
          <Notice tone="error">{error}</Notice>
        </div>
      ) : null}
    </Card>
  );
}
