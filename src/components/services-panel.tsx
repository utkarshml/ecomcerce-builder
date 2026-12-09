'use client';

import { CheckCircle2, LoaderCircle, Save, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '@/lib/client';
import type { RedisMode, ServicesView } from '@/lib/services';
import { Button, Card, Field, Input, Notice } from './ui';

interface Check {
  ok: boolean;
  error?: string;
  warning?: string;
  roundTripMs?: number;
}

/** The shop's file storage bucket and Redis, each with a connection test. */
export function ServicesPanel({
  storeId,
  initial,
  onSaved,
}: {
  storeId: string;
  initial: ServicesView;
  onSaved: () => void;
}) {
  const [services, setServices] = useState(initial);
  return (
    <div className="space-y-6">
      <BucketForm
        storeId={storeId}
        current={services.bucket}
        onChange={(next) => (setServices(next), onSaved())}
      />
      <RedisForm
        storeId={storeId}
        current={services.redis}
        sharedAvailable={services.sharedRedis}
        onChange={(next) => (setServices(next), onSaved())}
      />
    </div>
  );
}

function Result({ check, savedText }: { check: Check | null; savedText?: string | null }) {
  if (!check) return null;
  if (!check.ok) return <Notice tone="error">{check.error}</Notice>;
  return (
    <div className="space-y-2">
      <Notice tone="success">
        <span className="inline-flex items-center gap-1.5">
          <CheckCircle2 className="size-4" aria-hidden />
          {savedText ?? 'The connection works.'}
          {check.roundTripMs !== undefined ? ` (${check.roundTripMs} ms)` : ''}
        </span>
      </Notice>
      {check.warning ? <Notice tone="warning">{check.warning}</Notice> : null}
    </div>
  );
}

function BucketForm({
  storeId,
  current,
  onChange,
}: {
  storeId: string;
  current: ServicesView['bucket'];
  onChange: (services: ServicesView) => void;
}) {
  const [endpoint, setEndpoint] = useState(current?.endpoint ?? '');
  const [bucket, setBucket] = useState(current?.bucket ?? '');
  const [region, setRegion] = useState(current?.region ?? 'auto');
  const [accessKeyId, setAccessKeyId] = useState(current?.accessKeyId ?? '');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [fileUrl, setFileUrl] = useState(current?.fileUrl ?? '');
  const [prefix, setPrefix] = useState(current?.prefix ?? '');
  const [forcePathStyle, setForcePathStyle] = useState(current?.forcePathStyle ?? false);
  const [aclNone, setAclNone] = useState(current?.aclNone ?? true);
  const [pending, setPending] = useState<'test' | 'save' | 'remove' | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [savedText, setSavedText] = useState<string | null>(null);

  async function send(action: 'test' | 'save') {
    setPending(action);
    setCheck(null);
    setSavedText(null);
    try {
      const result = await api<{ check: Check; services: ServicesView }>(
        `/api/stores/${storeId}/services/bucket`,
        {
          body: {
            action,
            config: {
              endpoint,
              bucket,
              region,
              accessKeyId,
              secretAccessKey,
              fileUrl,
              prefix,
              forcePathStyle,
              aclNone,
            },
          },
        },
      );
      setCheck(result.check);
      if (action === 'save' && result.check.ok) {
        setSavedText('Saved. Restart the backend (below) to start storing files in this bucket.');
        setSecretAccessKey('');
        onChange(result.services);
      }
    } catch (caught) {
      setCheck({ ok: false, error: errorMessage(caught) });
    } finally {
      setPending(null);
    }
  }

  async function remove() {
    setPending('remove');
    setCheck(null);
    try {
      const result = await api<{ services: ServicesView }>(
        `/api/stores/${storeId}/services/bucket`,
        { method: 'DELETE' },
      );
      onChange(result.services);
      setSavedText(null);
    } catch (caught) {
      setCheck({ ok: false, error: errorMessage(caught) });
    } finally {
      setPending(null);
    }
  }

  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">File storage</h2>
        {current ? (
          <span className="text-sm text-emerald-700">Connected: {current.bucket}</span>
        ) : (
          <span className="text-sm text-zinc-500">Not connected</span>
        )}
      </div>
      <p className="mt-1 text-sm leading-6 text-zinc-500">
        An S3-compatible bucket for product images and the logo (AWS S3, Cloudflare R2, Google Cloud
        Storage with HMAC keys…). Without one, uploaded images live on the container&apos;s disk and
        are lost when it restarts.
      </p>
      <form
        className="mt-4 space-y-4"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void send('save');
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Endpoint"
            hint="Leave empty for AWS S3. R2: https://<account>.r2.cloudflarestorage.com"
          >
            <Input
              value={endpoint}
              onChange={(event) => setEndpoint(event.target.value)}
              placeholder="https://…"
              className="font-mono text-xs"
            />
          </Field>
          <Field label="Bucket">
            <Input value={bucket} onChange={(event) => setBucket(event.target.value)} required />
          </Field>
          <Field label="Region" hint='Use "auto" for R2 and Google Cloud Storage.'>
            <Input value={region} onChange={(event) => setRegion(event.target.value)} required />
          </Field>
          <Field
            label="Public file URL"
            hint="Where uploaded files can be read, e.g. a CDN or the bucket's public address."
          >
            <Input
              value={fileUrl}
              onChange={(event) => setFileUrl(event.target.value)}
              placeholder="https://cdn.example.com"
              className="font-mono text-xs"
              required
            />
          </Field>
          <Field label="Access key id">
            <Input
              value={accessKeyId}
              onChange={(event) => setAccessKeyId(event.target.value)}
              autoComplete="off"
              required
            />
          </Field>
          <Field
            label="Secret access key"
            hint={current?.hasSecret ? 'Saved. Leave empty to keep it.' : undefined}
          >
            <Input
              type="password"
              value={secretAccessKey}
              onChange={(event) => setSecretAccessKey(event.target.value)}
              autoComplete="new-password"
              placeholder={current?.hasSecret ? '••••••••' : ''}
              required={!current?.hasSecret}
            />
          </Field>
          <Field
            label="Folder in the bucket (optional)"
            hint="A prefix such as shop-name/, to share one bucket between shops."
          >
            <Input
              value={prefix}
              onChange={(event) => setPrefix(event.target.value)}
              className="font-mono text-xs"
            />
          </Field>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-zinc-700">
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={forcePathStyle}
              onChange={(event) => setForcePathStyle(event.target.checked)}
              className="size-4"
            />
            Path-style addresses (MinIO, Neon)
          </label>
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={aclNone}
              onChange={(event) => setAclNone(event.target.checked)}
              className="size-4"
            />
            Bucket rejects ACLs (R2, Google Cloud Storage, most new AWS buckets)
          </label>
        </div>
        <Result check={check} savedText={savedText} />
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="secondary"
            onClick={() => send('test')}
            disabled={pending !== null}
          >
            {pending === 'test' ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : null}
            Test connection
          </Button>
          <Button type="submit" disabled={pending !== null}>
            {pending === 'save' ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : (
              <Save className="size-4" aria-hidden />
            )}
            Test and save
          </Button>
          {current ? (
            <Button
              type="button"
              variant="ghost"
              onClick={remove}
              disabled={pending !== null}
              className="text-red-700 hover:bg-red-50 hover:text-red-800"
            >
              <Trash2 className="size-4" aria-hidden />
              Disconnect
            </Button>
          ) : null}
        </div>
      </form>
    </Card>
  );
}

function RedisForm({
  storeId,
  current,
  sharedAvailable,
  onChange,
}: {
  storeId: string;
  current: ServicesView['redis'];
  sharedAvailable: boolean;
  onChange: (services: ServicesView) => void;
}) {
  const [mode, setMode] = useState<RedisMode>(
    current?.mode ?? (sharedAvailable ? 'shared' : 'external'),
  );
  const [url, setUrl] = useState('');
  const [cache, setCache] = useState(current?.cache ?? true);
  const [copy, setCopy] = useState(true);
  const [pending, setPending] = useState<'test' | 'save' | 'remove' | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [savedText, setSavedText] = useState<string | null>(null);
  // Saving moves the shop to another Redis: its keys can come along.
  const switching =
    current !== null && (mode !== current.mode || (mode === 'external' && url.trim() !== ''));
  // A saved external connection string can be kept by leaving the field empty.
  const keepsSavedUrl = current?.mode === 'external';

  async function send(action: 'test' | 'save') {
    setPending(action);
    setCheck(null);
    setSavedText(null);
    try {
      const result = await api<{ check: Check; services: ServicesView }>(
        `/api/stores/${storeId}/services/redis`,
        {
          body: {
            action,
            mode,
            url: mode === 'external' ? url : undefined,
            cache,
            copy: switching && copy,
          },
        },
      );
      setCheck(result.check);
      if (action === 'save' && result.check.ok) {
        const copied = (result.check as Check & { copied?: number }).copied;
        setSavedText(
          `Saved${copied !== undefined ? `, ${copied} keys copied` : ''}. Restart the backend (below) to start using it.`,
        );
        setUrl('');
        onChange(result.services);
      }
    } catch (caught) {
      setCheck({ ok: false, error: errorMessage(caught) });
    } finally {
      setPending(null);
    }
  }

  async function remove() {
    setPending('remove');
    setCheck(null);
    try {
      const result = await api<{ services: ServicesView }>(
        `/api/stores/${storeId}/services/redis`,
        { method: 'DELETE' },
      );
      onChange(result.services);
      setSavedText(null);
    } catch (caught) {
      setCheck({ ok: false, error: errorMessage(caught) });
    } finally {
      setPending(null);
    }
  }

  const status = !current
    ? null
    : current.mode === 'shared'
      ? `This server's Redis, database ${current.database}`
      : current.host;

  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">Redis</h2>
        {status ? (
          <span className="text-sm text-emerald-700">
            Connected: {status}
            {current?.cache ? ' · caching on' : ''}
          </span>
        ) : (
          <span className="text-sm text-zinc-500">Not connected</span>
        )}
      </div>
      <p className="mt-1 text-sm leading-6 text-zinc-500">
        The backend uses it for sessions, workflows and locks, and can cache store queries in it,
        which makes product and category pages much faster under load.
      </p>
      <form
        className="mt-4 space-y-4"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void send('save');
        }}
      >
        <fieldset className="space-y-2">
          <label
            className={`flex items-start gap-2 text-sm ${sharedAvailable ? 'text-zinc-800' : 'text-zinc-400'}`}
          >
            <input
              type="radio"
              name="redis-mode"
              className="mt-0.5 size-4"
              checked={mode === 'shared'}
              disabled={!sharedAvailable}
              onChange={() => setMode('shared')}
            />
            <span>
              <span className="font-medium">This server&apos;s Redis</span>
              <span className="block text-zinc-500">
                {sharedAvailable
                  ? 'The builder gives this shop a database of its own, so no other shop shares its cache or jobs.'
                  : 'Not set up on this builder (SHARED_REDIS_URL).'}
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-zinc-800">
            <input
              type="radio"
              name="redis-mode"
              className="mt-0.5 size-4"
              checked={mode === 'external'}
              onChange={() => setMode('external')}
            />
            <span>
              <span className="font-medium">Another Redis</span>
              <span className="block text-zinc-500">
                Your own Redis, e.g. Upstash or Redis Cloud. Give each shop its own database or
                instance.
              </span>
            </span>
          </label>
        </fieldset>
        {mode === 'external' ? (
          <Field
            label="Connection string"
            hint={
              keepsSavedUrl
                ? 'Saved. Leave empty to keep it, or paste a new one.'
                : 'For example rediss://default:password@host:6379/0'
            }
          >
            <Input
              type="password"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              autoComplete="off"
              placeholder={keepsSavedUrl ? '••••••••' : 'rediss://…'}
              required={!keepsSavedUrl}
            />
          </Field>
        ) : null}
        <label className="inline-flex items-center gap-2 text-sm text-zinc-700">
          <input
            type="checkbox"
            checked={cache}
            onChange={(event) => setCache(event.target.checked)}
            className="size-4"
          />
          Cache product lists and other store queries in Redis
        </label>
        {switching ? (
          <label className="flex items-start gap-2 text-sm text-zinc-700">
            <input
              type="checkbox"
              checked={copy}
              onChange={(event) => setCopy(event.target.checked)}
              className="mt-0.5 size-4"
            />
            <span>
              Copy the data in the current Redis to the new one
              <span className="block text-zinc-500">
                Queued jobs and sessions come along. The cache would refill by itself anyway.
              </span>
            </span>
          </label>
        ) : null}
        <Result check={check} savedText={savedText} />
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="secondary"
            onClick={() => send('test')}
            disabled={pending !== null}
          >
            {pending === 'test' ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : null}
            Test connection
          </Button>
          <Button type="submit" disabled={pending !== null}>
            {pending === 'save' ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : (
              <Save className="size-4" aria-hidden />
            )}
            Test and save
          </Button>
          {current ? (
            <Button
              type="button"
              variant="ghost"
              onClick={remove}
              disabled={pending !== null}
              className="text-red-700 hover:bg-red-50 hover:text-red-800"
            >
              <Trash2 className="size-4" aria-hidden />
              Disconnect
            </Button>
          ) : null}
        </div>
      </form>
    </Card>
  );
}
