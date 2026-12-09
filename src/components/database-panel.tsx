'use client';

import { ArrowRightLeft, DatabaseZap, LoaderCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorMessage } from '@/lib/client';
import { Button, Card, Field, Input, Notice, Select, Textarea } from './ui';

export interface DatabaseInfo {
  host: string;
  name: string;
  /** The saved server the shop's database is on, if any. */
  serverId: string | null;
  serverName: string | null;
}

interface TestResult {
  ok: boolean;
  error?: string;
  message?: string;
  empty?: boolean;
  hasShopData?: boolean;
}

const OTHER = '__other__';

/** Where the shop's data lives, moving it to another database, and running migrations. */
export function DatabasePanel({
  storeId,
  current,
  servers,
  canApply,
}: {
  storeId: string;
  current: DatabaseInfo;
  servers: Array<{ id: string; name: string; host: string }>;
  canApply: boolean;
}) {
  const router = useRouter();
  const choices = servers.filter((server) => server.id !== current.serverId);
  const [choice, setChoice] = useState(choices[0]?.id ?? OTHER);
  const [url, setUrl] = useState('');
  const [caCert, setCaCert] = useState('');
  const [copy, setCopy] = useState(true);
  const [pending, setPending] = useState<'test' | 'move' | 'migrate' | null>(null);
  const [test, setTest] = useState<TestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const target =
    choice === OTHER ? { url, caCert: caCert || undefined } : { serverId: choice };

  async function run(action: 'test' | 'move' | 'migrate') {
    setPending(action);
    setError(null);
    if (action === 'test') setTest(null);
    try {
      if (action === 'test') {
        setTest(await api<TestResult>(`/api/stores/${storeId}/database`, { body: { action, target } }));
        return;
      }
      await api(`/api/stores/${storeId}/database`, {
        body: action === 'move' ? { action, target, copy } : { action },
      });
      // The store page shows the copy, the migrations and the restart step by step.
      router.push(`/stores/${storeId}`);
      router.refresh();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setPending(null);
    }
  }

  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">Database</h2>
        <span className="text-sm text-emerald-700">
          {current.serverName ? `${current.serverName} · ` : ''}
          <span className="font-mono text-xs">
            {current.name} @ {current.host}
          </span>
        </span>
      </div>
      <p className="mt-1 text-sm leading-6 text-zinc-500">
        The PostgreSQL database with the shop&apos;s products, orders and customers. Move it to
        another server or an outside database (Supabase, Neon, RDS…), or run the backend&apos;s
        migrations again.
      </p>

      <div className="mt-5 space-y-4">
        <Field label="Move to">
          <Select
            value={choice}
            onChange={(event) => {
              setChoice(event.target.value);
              setTest(null);
            }}
          >
            {choices.map((server) => (
              <option key={server.id} value={server.id}>
                {server.name} ({server.host}) — a database of its own is created there
              </option>
            ))}
            <option value={OTHER}>Another database (connection string)</option>
          </Select>
        </Field>

        {choice === OTHER ? (
          <>
            <Field
              label="Connection string"
              hint="postgresql://user:password@host:5432/database. Use an empty database to copy into."
            >
              <Input
                type="password"
                value={url}
                onChange={(event) => {
                  setUrl(event.target.value);
                  setTest(null);
                }}
                autoComplete="off"
                placeholder="postgresql://…"
              />
            </Field>
            <Field
              label="CA certificate (optional)"
              hint="Needed when the provider signs its own certificate (Supabase, Aiven, Cloud SQL)."
            >
              <Textarea
                rows={3}
                value={caCert}
                onChange={(event) => setCaCert(event.target.value)}
                placeholder="-----BEGIN CERTIFICATE-----"
              />
            </Field>
          </>
        ) : null}

        <fieldset className="space-y-2">
          <label className="flex items-start gap-2 text-sm text-zinc-800">
            <input
              type="radio"
              name="database-copy"
              className="mt-0.5 size-4"
              checked={copy}
              onChange={() => setCopy(true)}
            />
            <span>
              <span className="font-medium">Copy this shop&apos;s data there</span>
              <span className="block text-zinc-500">
                The new database must be empty. The shop is paused while the data is copied
                (usually a few minutes); the old database is kept as it is.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-zinc-800">
            <input
              type="radio"
              name="database-copy"
              className="mt-0.5 size-4"
              checked={!copy}
              onChange={() => setCopy(false)}
            />
            <span>
              <span className="font-medium">It already holds this shop&apos;s data</span>
              <span className="block text-zinc-500">
                For example a restored backup. The shop just switches to it.
              </span>
            </span>
          </label>
        </fieldset>

        {test ? (
          test.ok ? (
            <Notice
              tone={
                (copy && test.empty) || (!copy && test.hasShopData) ? 'success' : 'warning'
              }
            >
              {test.message}
              {copy && !test.empty
                ? ' Data is only copied into an empty database.'
                : !copy && !test.hasShopData
                  ? ' Choose “Copy this shop’s data there” instead.'
                  : ''}
            </Notice>
          ) : (
            <Notice tone="error">{test.error}</Notice>
          )
        ) : null}
        {error ? <Notice tone="error">{error}</Notice> : null}
        {!canApply ? (
          <Notice tone="info">Available once setup has finished and no deploy is running.</Notice>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="secondary"
            onClick={() => run('test')}
            disabled={pending !== null || (choice === OTHER && !url.trim())}
          >
            {pending === 'test' ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : null}
            Test
          </Button>
          <Button
            type="button"
            onClick={() => run('move')}
            disabled={!canApply || pending !== null || (choice === OTHER && !url.trim())}
          >
            {pending === 'move' ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : (
              <ArrowRightLeft className="size-4" aria-hidden />
            )}
            Move the shop to this database
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => run('migrate')}
            disabled={!canApply || pending !== null}
            title="Runs the backend's database migrations on the current database"
          >
            {pending === 'migrate' ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : (
              <DatabaseZap className="size-4" aria-hidden />
            )}
            Run migrations
          </Button>
        </div>
      </div>
    </Card>
  );
}
