'use client';

import { Lock, LoaderCircle, Plus, Save, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, errorMessage } from '@/lib/client';
import type { EnvTarget, EnvView } from '@/lib/env';
import { Button, Card, Input, Notice } from './ui';

interface Row {
  key: number;
  name: string;
  /** Empty for a saved secret the user has not retyped: the saved value is kept. */
  value: string;
  secret: boolean;
  /** A secret that already has a saved value. */
  saved: boolean;
}

let nextKey = 1;
const toRows = (view: EnvView, target: EnvTarget): Row[] =>
  view[target].map((variable) => ({
    key: nextKey++,
    name: variable.name,
    value: variable.value ?? '',
    secret: variable.secret,
    saved: variable.secret,
  }));

const COPY: Record<EnvTarget, { title: string; text: string }> = {
  backend: {
    title: 'Backend variables',
    text: 'Passed to the shop’s backend container and its migration job. Mark keys and passwords as secret: they are stored in Google Secret Manager and never shown again.',
  },
  storefront: {
    title: 'Storefront variables',
    text: 'Set on the shop’s Vercel project. Variables starting with NEXT_PUBLIC_ are built into the pages, so they are visible to visitors and need a redeploy.',
  },
};

/** Free-form environment variables of one target (backend or storefront). */
export function EnvEditor({
  storeId,
  target,
  initial,
  onSaved,
}: {
  storeId: string;
  target: EnvTarget;
  initial: EnvView;
  onSaved: () => void;
}) {
  const [rows, setRows] = useState<Row[]>(() => toRows(initial, target));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const managed = initial.managed[target];

  const update = (key: number, patch: Partial<Row>) => {
    setSaved(false);
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const variables = rows
        .filter((row) => row.name.trim())
        .map((row) => ({
          name: row.name.trim().toUpperCase(),
          secret: row.secret,
          // A saved secret left empty keeps its value.
          ...(row.secret && row.saved && row.value === '' ? {} : { value: row.value }),
        }));
      const view = await api<EnvView>(`/api/stores/${storeId}/env`, {
        method: 'PUT',
        body: { target, variables },
      });
      setRows(toRows(view, target));
      setSaved(true);
      onSaved();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <h2 className="text-base font-semibold">{COPY[target].title}</h2>
      <p className="mt-1 text-sm leading-6 text-zinc-500">{COPY[target].text}</p>

      <div className="mt-4 space-y-2">
        {rows.length === 0 ? (
          <p className="text-sm text-zinc-500">No variables of the shop&apos;s own yet.</p>
        ) : null}
        {rows.map((row) => (
          <div key={row.key} className="flex flex-wrap items-center gap-2">
            <div className="w-full sm:w-56">
              <Input
                value={row.name}
                onChange={(event) =>
                  update(row.key, {
                    name: event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'),
                  })
                }
                placeholder="NAME"
                className="font-mono text-xs"
                aria-label="Variable name"
              />
            </div>
            <div className="min-w-48 flex-1">
              <Input
                type={row.secret ? 'password' : 'text'}
                value={row.value}
                onChange={(event) => update(row.key, { value: event.target.value })}
                placeholder={row.secret && row.saved ? 'Saved; type to replace' : 'value'}
                className="font-mono text-xs"
                autoComplete="off"
                aria-label={`Value of ${row.name || 'variable'}`}
              />
            </div>
            <label className="inline-flex items-center gap-1.5 text-sm text-zinc-600">
              <input
                type="checkbox"
                checked={row.secret}
                onChange={(event) =>
                  update(row.key, { secret: event.target.checked, saved: false })
                }
                className="size-4"
              />
              Secret
            </label>
            <Button
              variant="ghost"
              onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}
              aria-label={`Remove ${row.name}`}
              className="h-9 px-2 text-zinc-500"
            >
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </div>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          onClick={() =>
            setRows((current) => [
              ...current,
              { key: nextKey++, name: '', value: '', secret: false, saved: false },
            ])
          }
        >
          <Plus className="size-4" aria-hidden />
          Add variable
        </Button>
        <Button onClick={save} disabled={saving}>
          {saving ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden />
          ) : (
            <Save className="size-4" aria-hidden />
          )}
          Save {target} variables
        </Button>
      </div>
      {error ? (
        <div className="mt-3">
          <Notice tone="error">{error}</Notice>
        </div>
      ) : null}
      {saved ? (
        <div className="mt-3">
          <Notice tone="success">
            Saved.{' '}
            {target === 'backend'
              ? 'Restart the backend (below) to use them.'
              : 'Redeploy the storefront (below) to use them.'}
          </Notice>
        </div>
      ) : null}

      <details className="mt-4 text-sm text-zinc-500">
        <summary className="cursor-pointer">Set by the builder ({managed.length})</summary>
        <p className="mt-2 flex flex-wrap gap-1.5">
          {managed.map((name) => (
            <span
              key={name}
              className="inline-flex items-center gap-1 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-xs text-zinc-600"
            >
              <Lock className="size-3" aria-hidden />
              {name}
            </span>
          ))}
        </p>
      </details>
    </Card>
  );
}
