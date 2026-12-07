'use client';

import { ArrowLeft, ArrowRight, Check, LoaderCircle } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorMessage } from '@/lib/client';
import type { DatabaseServerView } from '@/lib/database-servers';
import type { DatabaseCheck } from '@/lib/provision/database';
import type { ReleaseKind, ReleaseView } from '@/lib/releases';
import { releaseLabel } from '@/lib/upload-release';
import { ReleaseUploadForm } from './release-upload-form';
import { Button, Card, Field, Input, Notice, Select, Textarea, cx } from './ui';

interface WizardProps {
  regions: Array<{ id: string; label: string }>;
  /** Database servers the team has saved; a new shop can get its own database on one of them. */
  servers: DatabaseServerView[];
  defaultRegion: string;
  /** What happens after "Create store", shown on the review step. */
  setupSteps: string[];
  /** Standalone frontend releases that are ready, newest first. */
  frontendReleases: ReleaseView[];
  /** Backend releases that are ready or still building, newest first. */
  backendReleases: ReleaseView[];
  referenceService: string;
}

const STEPS = ['Shop', 'Code', 'Database', 'Review'];
const SLUG_PATTERN = /^[a-z][a-z0-9-]{1,28}[a-z0-9]$/;
const DOMAIN_PATTERN = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const NEW_UPLOAD = '__upload__';

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, 30)
    .replace(/-+$/, '');
}

const cleanDomain = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');

export function StoreWizard({
  regions,
  servers,
  defaultRegion,
  setupSteps,
  frontendReleases,
  backendReleases,
  referenceService,
}: WizardProps) {
  const router = useRouter();
  const [step, setStep] = useState(0);

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [contactEmail, setContactEmail] = useState('');
  const [customDomain, setCustomDomain] = useState('');

  // Releases can be uploaded from this page; keep them alongside the ones passed in.
  const [frontends, setFrontends] = useState(frontendReleases);
  const [backends, setBackends] = useState(backendReleases);
  const [frontend, setFrontend] = useState(frontendReleases[0]?.id ?? NEW_UPLOAD);
  const [backend, setBackend] = useState(backendReleases[0]?.id ?? NEW_UPLOAD);
  const [catalog, setCatalog] = useState<'markets' | 'demo' | 'none'>('markets');

  const [databaseMode, setDatabaseMode] = useState<'server' | 'url'>(
    servers.length > 0 ? 'server' : 'url',
  );
  const [serverId, setServerId] = useState(servers[0]?.id ?? '');
  const [databaseUrl, setDatabaseUrl] = useState('');
  const [caCert, setCaCert] = useState('');
  const [region, setRegion] = useState(servers[0]?.region ?? defaultRegion);

  const [check, setCheck] = useState<DatabaseCheck | null>(null);
  /** The exact inputs the last successful test covered; changing any of them invalidates it. */
  const [checkedInputs, setCheckedInputs] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const domain = cleanDomain(customDomain);
  const server = servers.find((item) => item.id === serverId);
  const databaseInputs =
    databaseMode === 'server'
      ? `server\n${serverId}\n${slug}`
      : `url\n${databaseUrl.trim()}\n${caCert.trim()}`;
  const databaseVerified = Boolean(check?.ok) && checkedInputs === databaseInputs;
  const selectedFrontend = frontends.find((release) => release.id === frontend);
  const selectedBackend = backends.find((release) => release.id === backend);
  const selectedRegion = regions.find((item) => item.id === region);

  const stepProblem = [
    name.trim().length < 2
      ? 'Give the shop a name.'
      : !SLUG_PATTERN.test(slug)
        ? 'The shop address needs 3 to 30 lowercase letters, digits or hyphens, starting with a letter.'
        : !/^\S+@\S+\.\S+$/.test(contactEmail)
          ? "Enter the shop owner's email."
          : domain && !DOMAIN_PATTERN.test(domain)
            ? "The customer's domain should look like shop.example.com."
            : null,
    !selectedFrontend
      ? 'Choose or upload the frontend.'
      : backend === NEW_UPLOAD
        ? 'Choose or upload the backend.'
        : null,
    databaseVerified ? null : 'Test the connection before continuing.',
    null,
  ][step];

  function changeName(value: string) {
    setName(value);
    if (!slugEdited) setSlug(slugify(value));
  }

  function chooseServer(id: string) {
    setServerId(id);
    // Run the backend next to the database it will use.
    const chosen = servers.find((item) => item.id === id);
    if (chosen) setRegion(chosen.region);
  }

  async function testDatabase() {
    setBusy(true);
    setError(null);
    setCheck(null);
    try {
      const result = await api<DatabaseCheck>('/api/database/check', {
        body: databaseMode === 'server' ? { serverId, slug } : { databaseUrl, caCert },
      });
      setCheck(result);
      setCheckedInputs(result.ok ? databaseInputs : null);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function createStore() {
    setBusy(true);
    setError(null);
    try {
      const created = await api<{ id: string }>('/api/stores', {
        body: {
          name: name.trim(),
          slug,
          region,
          contactEmail,
          customDomain: domain || undefined,
          storefrontReleaseId: frontend,
          catalog,
          ...(backend !== 'default' ? { backendReleaseId: backend } : {}),
          ...(databaseMode === 'server' ? { databaseServerId: serverId } : { databaseUrl, caCert }),
        },
      });
      router.push(`/stores/${created.id}`);
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  }

  function goTo(next: number) {
    setError(null);
    setStep(next);
  }

  return (
    <div>
      <ol className="mb-6 flex flex-wrap items-center gap-x-2 gap-y-2 text-sm">
        {STEPS.map((label, index) => (
          <li key={label} className="flex items-center gap-2">
            <span
              className={cx(
                'flex size-7 items-center justify-center rounded-full text-xs font-semibold',
                index < step
                  ? 'bg-emerald-600 text-white'
                  : index === step
                    ? 'bg-indigo-600 text-white'
                    : 'bg-zinc-200 text-zinc-600',
              )}
            >
              {index < step ? <Check className="size-4" aria-hidden /> : index + 1}
            </span>
            <span className={index === step ? 'font-medium text-zinc-900' : 'text-zinc-500'}>
              {label}
            </span>
            {index < STEPS.length - 1 ? (
              <span className="mx-1 h-px w-6 bg-zinc-300" aria-hidden />
            ) : null}
          </li>
        ))}
      </ol>

      <Card>
        {step === 0 ? (
          <div className="space-y-5">
            <Heading title="Shop details" text="Who the shop is for and where it will live." />
            <Field label="Shop name" hint="Shown on the storefront.">
              <Input
                value={name}
                onChange={(event) => changeName(event.target.value)}
                placeholder="Acme Outfitters"
                autoFocus
              />
            </Field>
            <Field
              label="Shop address"
              hint="Lowercase letters, digits and hyphens. It names the shop's backend, its database and its free storefront address."
            >
              <Input
                value={slug}
                onChange={(event) => {
                  setSlugEdited(true);
                  setSlug(event.target.value.toLowerCase());
                }}
                placeholder="acme-outfitters"
                className="font-mono"
              />
            </Field>
            <Field
              label="Shop owner's email"
              hint="Shown to customers as the contact address, and becomes the owner's login for the store admin."
            >
              <Input
                type="email"
                value={contactEmail}
                onChange={(event) => setContactEmail(event.target.value)}
                placeholder="owner@example.com"
              />
            </Field>
            <Field
              label="Customer's domain (optional)"
              hint="The domain the owner wants the shop on. It is attached during setup, and you get the DNS records to send them. Leave empty to start on the free address and attach a domain later."
            >
              <Input
                value={customDomain}
                onChange={(event) => setCustomDomain(event.target.value)}
                placeholder="shop.example.com"
                className="font-mono"
                spellCheck={false}
              />
            </Field>
          </div>
        ) : null}

        {step === 1 ? (
          <div className="space-y-6">
            <Heading
              title="Code"
              text="The frontend and backend this shop runs. Pick versions already uploaded, or upload them here: the frontend is built on Vercel, the backend on Google Cloud Build."
            />
            <ReleasePicker
              kind="storefront"
              title="Frontend"
              hint="A theme's frontend folder (store-themes/<theme>/frontend). Its design and pages are the shop's theme."
              releases={frontends}
              value={frontend}
              onChange={setFrontend}
              onUploaded={(release) => {
                setFrontends((current) => [release, ...current]);
                setFrontend(release.id);
              }}
            />
            <ReleasePicker
              kind="backend"
              title="Backend"
              hint="A theme's backend folder (store-themes/<theme>/backend). A new one takes a few minutes to build; the shop can be created meanwhile and setup waits for it."
              releases={backends}
              value={backend}
              onChange={setBackend}
              onUploaded={(release) => {
                setBackends((current) => [release, ...current]);
                setBackend(release.id);
              }}
              defaultOption={`Same image as the “${referenceService}” service`}
            />
            <div>
              <p className="text-sm font-medium text-zinc-800">Starting catalog</p>
              <p className="mt-1 text-sm leading-6 text-zinc-500">
                What the backend is filled with. Theme home pages show products by category and
                collection, so an empty shop shows empty sections until the owner adds products.
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <ModeOption
                  selected={catalog === 'markets'}
                  onSelect={() => setCatalog('markets')}
                  title="Selling regions"
                  text="Europe, North America, India, Australia and the Middle East with their currencies, plus the theme's categories. No demo products."
                />
                <ModeOption
                  selected={catalog === 'demo'}
                  onSelect={() => setCatalog('demo')}
                  title="Demo catalog"
                  text="The same, plus about 50 demo products, customers and reviews. For showing the client a full shop."
                />
                <ModeOption
                  selected={catalog === 'none'}
                  onSelect={() => setCatalog('none')}
                  title="Nothing extra"
                  text="Only Medusa's 4 sample products and one Europe region (EUR)."
                />
              </div>
            </div>
          </div>
        ) : null}

        {step === 2 ? (
          <div className="space-y-5">
            <Heading
              title="Database"
              text="Each shop keeps its products, customers and orders in its own PostgreSQL database."
            />

            <div className="grid gap-3 sm:grid-cols-2">
              <ModeOption
                selected={databaseMode === 'server'}
                disabled={servers.length === 0}
                onSelect={() => setDatabaseMode('server')}
                title="On one of our servers"
                text={
                  servers.length === 0
                    ? 'No server is saved yet.'
                    : 'A new database is created for this shop.'
                }
              />
              <ModeOption
                selected={databaseMode === 'url'}
                onSelect={() => setDatabaseMode('url')}
                title="Connection string"
                text="Use a database that already exists, for example one the customer provides."
              />
            </div>

            {databaseMode === 'server' ? (
              <Field
                label="Database server"
                hint={
                  <>
                    The shop gets its own database on this server, named{' '}
                    <span className="font-mono">shop_{slug.replace(/-/g, '_')}</span>. Servers are
                    managed under{' '}
                    <Link href="/databases" className="font-medium text-indigo-600 hover:underline">
                      Databases
                    </Link>
                    .
                  </>
                }
              >
                <Select value={serverId} onChange={(event) => chooseServer(event.target.value)}>
                  {servers.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} ({item.host})
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <>
                {servers.length === 0 ? (
                  <Notice>
                    Save your database servers once under{' '}
                    <Link href="/databases" className="font-medium text-indigo-600 hover:underline">
                      Databases
                    </Link>{' '}
                    and the builder will create a database per shop for you.
                  </Notice>
                ) : null}
                <Field
                  label="Connection string"
                  hint="For Supabase, use the “Session pooler” string from the Connect dialog. The direct one is IPv6-only and cannot be reached."
                >
                  <Textarea
                    rows={3}
                    value={databaseUrl}
                    onChange={(event) => setDatabaseUrl(event.target.value)}
                    placeholder="postgresql://user:password@host:5432/database"
                    spellCheck={false}
                  />
                </Field>
                <Field
                  label="CA certificate (only if the provider gives you one)"
                  hint="Needed when the database's certificate is signed by the provider itself, as with Supabase, Aiven and Cloud SQL."
                >
                  <Textarea
                    rows={3}
                    value={caCert}
                    onChange={(event) => setCaCert(event.target.value)}
                    placeholder="-----BEGIN CERTIFICATE-----"
                    spellCheck={false}
                  />
                </Field>
              </>
            )}

            <Field
              label="Backend region"
              hint="Pick the region closest to the database. The backend sends many small queries for every request, so distance to the database is what makes a shop slow."
            >
              <Select value={region} onChange={(event) => setRegion(event.target.value)}>
                {regions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label} ({item.id})
                  </option>
                ))}
              </Select>
            </Field>

            <div className="flex items-center gap-3">
              <Button
                variant="secondary"
                onClick={testDatabase}
                disabled={busy || (databaseMode === 'server' ? !serverId : !databaseUrl.trim())}
              >
                {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : null}
                {busy ? 'Testing…' : 'Test connection'}
              </Button>
              {databaseVerified ? (
                <span className="text-sm text-emerald-700">Connection works.</span>
              ) : null}
            </div>

            {check && !check.ok ? <Notice tone="error">{check.error}</Notice> : null}
            {check?.ok && databaseVerified ? (
              <Notice tone="success">
                {databaseMode === 'server'
                  ? check.willCreate
                    ? `${server?.name ?? 'The server'} is reachable (PostgreSQL ${check.version}). Setup will create the database “${check.database}” on it.`
                    : `${server?.name ?? 'The server'} is reachable (PostgreSQL ${check.version}).`
                  : `Connected to PostgreSQL ${check.version}, database “${check.database}”${check.tables === 0 ? ', which is empty.' : `, which has ${check.tables} tables.`}`}
              </Notice>
            ) : null}
            {databaseVerified
              ? check?.warnings.map((warning) => (
                  <Notice key={warning} tone="warning">
                    {warning}
                  </Notice>
                ))
              : null}
          </div>
        ) : null}

        {step === 3 ? (
          <div className="space-y-5">
            <Heading
              title="Review"
              text="Check the details, then create the shop. Setup takes a few minutes and you can watch each step."
            />
            <dl className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 text-sm">
              <Row label="Shop name" value={name.trim()} />
              <Row label="Shop address" value={slug} mono />
              <Row label="Shop owner's email" value={contactEmail} />
              <Row
                label="Customer's domain"
                value={domain || 'None yet (free address)'}
                mono={Boolean(domain)}
              />
              <Row
                label="Frontend"
                value={selectedFrontend ? releaseLabel(selectedFrontend) : ''}
                mono
              />
              <Row
                label="Backend"
                value={
                  selectedBackend ? releaseLabel(selectedBackend) : `Image of “${referenceService}”`
                }
                mono
              />
              <Row
                label="Starting catalog"
                value={
                  catalog === 'demo'
                    ? 'Demo catalog in five regions'
                    : catalog === 'markets'
                      ? 'Selling regions, no demo products'
                      : 'Sample products only'
                }
              />
              <Row
                label="Database"
                value={
                  databaseMode === 'server'
                    ? `${check?.database ?? ''} on ${server?.name ?? ''}${check?.willCreate ? ' (new)' : ''}`
                    : `${check?.host ?? ''} / ${check?.database ?? ''}`
                }
                mono
              />
              <Row
                label="Backend region"
                value={selectedRegion ? `${selectedRegion.label} (${selectedRegion.id})` : region}
              />
            </dl>
            <div>
              <p className="text-sm font-medium text-zinc-800">What happens next</p>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-6 text-zinc-600">
                {setupSteps.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ol>
            </div>
          </div>
        ) : null}

        {error ? (
          <div className="mt-5">
            <Notice tone="error">{error}</Notice>
          </div>
        ) : null}

        <div className="mt-8 flex items-center justify-between border-t border-zinc-200 pt-5">
          <Button variant="ghost" onClick={() => goTo(step - 1)} disabled={step === 0 || busy}>
            <ArrowLeft className="size-4" aria-hidden />
            Back
          </Button>
          <div className="flex items-center gap-3">
            {stepProblem && step !== 2 ? (
              <span className="text-sm text-zinc-500">{stepProblem}</span>
            ) : null}
            {step < STEPS.length - 1 ? (
              <Button onClick={() => goTo(step + 1)} disabled={Boolean(stepProblem) || busy}>
                Continue
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            ) : (
              <Button onClick={createStore} disabled={busy}>
                {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : null}
                {busy ? 'Creating…' : 'Create store'}
              </Button>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}

/** Choose an uploaded release, or upload a new one without leaving the wizard. */
function ReleasePicker(props: {
  kind: ReleaseKind;
  title: string;
  hint: string;
  releases: ReleaseView[];
  value: string;
  onChange: (id: string) => void;
  onUploaded: (release: ReleaseView) => void;
  /** An extra choice that needs no release (the backend's reference image). */
  defaultOption?: string;
}) {
  const [uploading, setUploading] = useState(false);
  return (
    <div className="rounded-lg border border-zinc-200 p-4">
      <Field label={props.title} hint={props.hint}>
        <Select
          value={props.value}
          onChange={(event) => props.onChange(event.target.value)}
          disabled={uploading}
        >
          {props.releases.map((release) => (
            <option key={release.id} value={release.id}>
              {releaseLabel(release)}
            </option>
          ))}
          {props.defaultOption ? <option value="default">{props.defaultOption}</option> : null}
          <option value={NEW_UPLOAD}>Upload a new {props.title.toLowerCase()}…</option>
        </Select>
      </Field>

      {props.value === NEW_UPLOAD ? (
        <div className="mt-4">
          <ReleaseUploadForm
            kind={props.kind}
            actionLabel={`Upload ${props.title.toLowerCase()}`}
            variant="secondary"
            onBusy={setUploading}
            onUploaded={props.onUploaded}
          />
        </div>
      ) : null}
    </div>
  );
}

function Heading({ title, text }: { title: string; text: string }) {
  return (
    <div>
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="mt-1 text-sm leading-6 text-zinc-500">{text}</p>
    </div>
  );
}

function ModeOption({
  selected,
  disabled,
  onSelect,
  title,
  text,
}: {
  selected: boolean;
  disabled?: boolean;
  onSelect: () => void;
  title: string;
  text: string;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={disabled}
      aria-pressed={selected}
      className={cx(
        'rounded-lg border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60',
        selected ? 'border-indigo-600 bg-indigo-50' : 'border-zinc-200 hover:border-zinc-400',
      )}
    >
      <span className="block text-sm font-medium text-zinc-900">{title}</span>
      <span className="mt-0.5 block text-sm leading-5 text-zinc-500">{text}</span>
    </button>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-6 px-4 py-2.5">
      <dt className="shrink-0 text-zinc-500">{label}</dt>
      <dd className={cx('min-w-0 truncate text-right text-zinc-900', mono && 'font-mono text-xs')}>
        {value}
      </dd>
    </div>
  );
}
