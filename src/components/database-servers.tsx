'use client';

import { LoaderCircle, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '@/lib/client';
import type { DatabaseServerView } from '@/lib/database-servers';
import { Button, Card, Field, Input, Notice, Select, Textarea } from './ui';

/** The team's saved database servers: list them, add one, forget one. */
export function DatabaseServers({
  initial,
  regions,
  defaultRegion,
}: {
  initial: DatabaseServerView[];
  regions: Array<{ id: string; label: string }>;
  defaultRegion: string;
}) {
  const [servers, setServers] = useState(initial);
  const [name, setName] = useState('');
  const [databaseUrl, setDatabaseUrl] = useState('');
  const [caCert, setCaCert] = useState('');
  const [region, setRegion] = useState(defaultRegion);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  async function add(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      setServers(
        await api<DatabaseServerView[]>('/api/database-servers', {
          body: { name, databaseUrl, caCert, region },
        }),
      );
      setSaved(`${name.trim()} is saved and can be chosen when creating a shop.`);
      setName('');
      setDatabaseUrl('');
      setCaCert('');
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function remove(server: DatabaseServerView) {
    setRemoving(server.id);
    setError(null);
    setSaved(null);
    try {
      setServers(
        await api<DatabaseServerView[]>(`/api/database-servers/${server.id}`, { method: 'DELETE' }),
      );
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRemoving(null);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <h2 className="text-base font-semibold">Saved servers</h2>
        {servers.length === 0 ? (
          <p className="mt-2 text-sm leading-6 text-zinc-500">
            None yet. Add a PostgreSQL server below and each new shop can get its own database on
            it.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-200">
            {servers.map((server) => (
              <li key={server.id} className="flex items-center justify-between gap-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{server.name}</p>
                  <p className="mt-0.5 truncate text-sm text-zinc-500">
                    <span className="font-mono text-xs">{server.host}</span> · backend region{' '}
                    {server.region} · {server.stores} {server.stores === 1 ? 'shop' : 'shops'}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  onClick={() => remove(server)}
                  disabled={removing !== null}
                  aria-label={`Remove ${server.name}`}
                  className="shrink-0 text-red-700 hover:bg-red-50 hover:text-red-800"
                >
                  {removing === server.id ? (
                    <LoaderCircle className="size-4 animate-spin" aria-hidden />
                  ) : (
                    <Trash2 className="size-4" aria-hidden />
                  )}
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        {servers.length > 0 ? (
          <p className="mt-3 text-xs leading-5 text-zinc-500">
            Removing a server only takes it off this list. Nothing on the server is deleted, and
            shops already on it keep working.
          </p>
        ) : null}
      </Card>

      <Card>
        <h2 className="text-base font-semibold">Add a server</h2>
        <p className="mt-1 text-sm leading-6 text-zinc-500">
          The connection is tested before it is saved. The connection string is stored encrypted and
          never shown again.
        </p>
        <form onSubmit={add} className="mt-5 space-y-4">
          <Field label="Name" hint="How the team will recognise it, for example “Aiven Bangalore”.">
            <Input value={name} onChange={(event) => setName(event.target.value)} required />
          </Field>
          <Field
            label="Connection string"
            hint="To any database on the server, with a user that is allowed to create databases. For Supabase, use the “Session pooler” string."
          >
            <Textarea
              rows={3}
              value={databaseUrl}
              onChange={(event) => setDatabaseUrl(event.target.value)}
              placeholder="postgresql://user:password@host:5432/defaultdb"
              spellCheck={false}
              required
            />
          </Field>
          <Field
            label="CA certificate (only if the provider gives you one)"
            hint="Needed for Supabase, Aiven and Cloud SQL, which sign their own certificates."
          >
            <Textarea
              rows={3}
              value={caCert}
              onChange={(event) => setCaCert(event.target.value)}
              placeholder="-----BEGIN CERTIFICATE-----"
              spellCheck={false}
            />
          </Field>
          <Field
            label="Backend region"
            hint="The Cloud Run region closest to this server. Shops created on it start their backend there."
          >
            <Select value={region} onChange={(event) => setRegion(event.target.value)}>
              {regions.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label} ({item.id})
                </option>
              ))}
            </Select>
          </Field>
          {error ? <Notice tone="error">{error}</Notice> : null}
          {saved ? <Notice tone="success">{saved}</Notice> : null}
          <Button type="submit" disabled={busy}>
            {busy ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : (
              <Plus className="size-4" aria-hidden />
            )}
            {busy ? 'Testing and saving…' : 'Test and save'}
          </Button>
        </form>
      </Card>
    </div>
  );
}
