import { query } from './db';
import { decrypt } from './crypto';
import { PROVISION_STEPS } from './provision/steps';

export type StoreStatus = 'provisioning' | 'ready' | 'failed' | 'deleting';
export type CatalogMode = 'markets' | 'demo' | 'none';
export type StepStatus = 'pending' | 'running' | 'done' | 'failed';

/**
 * A row of builder_stores. Stores belong to the team, not to one account: `owner_id`
 * only records who created the store. Secrets stay encrypted until a step needs them.
 */
/** Where a moving shop's data comes from; enough to go back if the copy fails. */
export interface PendingMove {
  /** Copy the data (true), or the target already holds it (false). */
  copy: boolean;
  from_url_enc: string;
  from_ca_cert: string | null;
  from_server_id: string | null;
  from_create_database: boolean;
}

export interface StoreRow {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  theme: string;
  region: string;
  /** The shop owner's address: shown on the storefront and used as their admin login. */
  contact_email: string;
  status: StoreStatus;
  database_url_enc: string;
  database_ca_cert: string | null;
  /** The saved server the store's database lives on, when the builder created it there. */
  database_server_id: string | null;
  /** True when setup must create the database itself before migrating. */
  create_database: boolean;
  backend_url: string | null;
  publishable_key: string | null;
  admin_email: string | null;
  admin_password_enc: string | null;
  storefront_url: string | null;
  vercel_project_id: string | null;
  /** The shop owner's own domain, entered when the store is created or added later. */
  custom_domain: string | null;
  /** The backend is switched off: it keeps its data but answers no requests. */
  paused: boolean;
  /** Database number on the shared Redis, or null. */
  redis_db: number | null;
  /** A database move in progress (see provision/engine.ts moveDatabase). */
  pending_move: PendingMove | null;
  /** The backend release the shop runs; null = the image of the reference backend service. */
  backend_release_id: string | null;
  /** The storefront release the shop runs; null = built from the Git branch. */
  storefront_release_id: string | null;
  /** The shop's own settings (see store-settings.ts). */
  config: Record<string, unknown>;
  /** What setup loads into the shop: regions only ('markets'), demo data ('demo'), or nothing. */
  catalog: CatalogMode;
  created_at: Date;
  updated_at: Date;
}

export interface StepRow {
  store_id: string;
  key: string;
  position: number;
  status: StepStatus;
  detail: string | null;
  data: Record<string, unknown>;
  started_at: Date | null;
  finished_at: Date | null;
}

/** What the browser gets: everything a team member needs to hand the shop over, but never the database URL. */
export interface StoreView {
  id: string;
  name: string;
  slug: string;
  theme: string;
  region: string;
  contactEmail: string;
  status: StoreStatus;
  paused: boolean;
  backendRelease: { id: string; version: string } | null;
  catalog: CatalogMode;
  storefrontRelease: { id: string; version: string } | null;
  databaseHost: string;
  databaseName: string;
  backendUrl: string | null;
  adminUrl: string | null;
  adminEmail: string | null;
  adminPassword: string | null;
  publishableKey: string | null;
  storefrontUrl: string | null;
  customDomain: string | null;
  createdBy: string | null;
  createdAt: string;
  steps: Array<{
    key: string;
    title: string;
    description: string;
    status: StepStatus;
    detail: string | null;
    startedAt: string | null;
    finishedAt: string | null;
  }>;
}

export interface NewStore {
  createdBy: string;
  name: string;
  slug: string;
  theme: string;
  region: string;
  contactEmail: string;
  customDomain: string | null;
  databaseUrlEnc: string;
  databaseCaCert: string | null;
  databaseServerId: string | null;
  createDatabase: boolean;
  backendReleaseId: string | null;
  storefrontReleaseId: string | null;
  catalog: CatalogMode;
}

export async function insertStore(input: NewStore): Promise<StoreRow | null> {
  const rows = await query<StoreRow>(
    `insert into builder_stores
       (owner_id, name, slug, theme, region, contact_email, custom_domain, database_url_enc, database_ca_cert, database_server_id, create_database, backend_release_id, storefront_release_id, catalog)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     on conflict (slug) do nothing
     returning *`,
    [
      input.createdBy,
      input.name,
      input.slug,
      input.theme,
      input.region,
      input.contactEmail,
      input.customDomain,
      input.databaseUrlEnc,
      input.databaseCaCert,
      input.databaseServerId,
      input.createDatabase,
      input.backendReleaseId,
      input.storefrontReleaseId,
      input.catalog,
    ],
  );
  const store = rows[0];
  if (!store) return null;

  // One row per setup step, so progress survives restarts and can be shown at any time.
  const values = PROVISION_STEPS.map(
    (_, index) => `($1, $${index * 2 + 2}, $${index * 2 + 3})`,
  ).join(', ');
  const params = PROVISION_STEPS.flatMap((step, index) => [step.key, index]);
  await query(`insert into builder_store_steps (store_id, key, position) values ${values}`, [
    store.id,
    ...params,
  ]);
  return store;
}

export async function findStore(id: string): Promise<StoreRow | null> {
  // Ids arrive from the URL; a malformed one is simply "not found".
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const rows = await query<StoreRow>('select * from builder_stores where id = $1', [id]);
  return rows[0] ?? null;
}

export type StoreListRow = StoreRow & { created_by_email: string | null };

/** Every store, newest first: the whole team works from one list. */
export async function listStores(): Promise<StoreListRow[]> {
  return query<StoreListRow>(
    `select s.*, u.email as created_by_email
       from builder_stores s left join builder_users u on u.id = s.owner_id
      order by s.created_at desc`,
  );
}

export async function listSteps(storeId: string): Promise<StepRow[]> {
  return query<StepRow>('select * from builder_store_steps where store_id = $1 order by position', [
    storeId,
  ]);
}

const STORE_COLUMNS = new Set([
  'status',
  'backend_url',
  'publishable_key',
  'admin_email',
  'admin_password_enc',
  'storefront_url',
  'vercel_project_id',
  'custom_domain',
  'paused',
  'backend_release_id',
  'storefront_release_id',
  'theme',
  'catalog',
  'database_url_enc',
  'database_ca_cert',
  'database_server_id',
  'create_database',
  'pending_move',
]);

export type StorePatch = Partial<
  Pick<
    StoreRow,
    | 'status'
    | 'backend_url'
    | 'publishable_key'
    | 'admin_email'
    | 'admin_password_enc'
    | 'storefront_url'
    | 'vercel_project_id'
    | 'custom_domain'
    | 'paused'
    | 'backend_release_id'
    | 'storefront_release_id'
    | 'theme'
    | 'catalog'
    | 'database_url_enc'
    | 'database_ca_cert'
    | 'database_server_id'
    | 'create_database'
    | 'pending_move'
  >
>;

export async function updateStore(id: string, patch: StorePatch): Promise<void> {
  const entries = Object.entries(patch).filter(([column]) => STORE_COLUMNS.has(column));
  if (entries.length === 0) return;
  const sets = entries.map(([column], index) => `${column} = $${index + 2}`).join(', ');
  await query(`update builder_stores set ${sets}, updated_at = now() where id = $1`, [
    id,
    ...entries.map(([, value]) => value),
  ]);
}

/** Removes the store from the builder. Its setup steps go with it (cascade). */
export async function deleteStoreRecord(id: string): Promise<void> {
  await query('delete from builder_stores where id = $1', [id]);
}

/** Host and database name of the store's database, for display. */
export function databaseLocation(store: StoreRow): { host: string; name: string } {
  try {
    const url = new URL(decrypt(store.database_url_enc));
    return { host: url.hostname, name: decodeURIComponent(url.pathname.slice(1)) };
  } catch {
    return { host: 'unknown', name: 'unknown' };
  }
}

export function toStoreView(
  store: StoreRow,
  steps: StepRow[],
  createdBy: string | null,
  releases: Map<string, string> = new Map(),
): StoreView {
  const release = (id: string | null) =>
    id && releases.has(id) ? { id, version: releases.get(id)! } : null;
  const byKey = new Map(steps.map((step) => [step.key, step]));
  const database = databaseLocation(store);
  return {
    id: store.id,
    name: store.name,
    slug: store.slug,
    theme: store.theme,
    region: store.region,
    contactEmail: store.contact_email,
    status: store.status,
    paused: store.paused,
    databaseHost: database.host,
    databaseName: database.name,
    backendUrl: store.backend_url,
    adminUrl: store.backend_url ? `${store.backend_url}/app` : null,
    adminEmail: store.admin_email,
    adminPassword: store.admin_password_enc ? decrypt(store.admin_password_enc) : null,
    publishableKey: store.publishable_key,
    storefrontUrl: store.storefront_url,
    customDomain: store.custom_domain,
    createdBy,
    backendRelease: release(store.backend_release_id),
    catalog: store.catalog,
    storefrontRelease: release(store.storefront_release_id),
    createdAt: store.created_at.toISOString(),
    steps: PROVISION_STEPS.map((definition) => {
      const row = byKey.get(definition.key);
      return {
        key: definition.key,
        title: definition.title,
        description: definition.description,
        status: row?.status ?? 'pending',
        detail: row?.detail ?? null,
        startedAt: row?.started_at?.toISOString() ?? null,
        finishedAt: row?.finished_at?.toISOString() ?? null,
      };
    }),
  };
}

export async function loadStoreView(id: string): Promise<StoreView | null> {
  const store = await findStore(id);
  if (!store) return null;
  const [steps, creator] = await Promise.all([
    listSteps(store.id),
    query<{ email: string }>('select email from builder_users where id = $1', [store.owner_id]),
  ]);
  const releaseIds = [store.backend_release_id, store.storefront_release_id].filter(Boolean);
  const releases = releaseIds.length
    ? await query<{ id: string; version: string }>(
        'select id, version from builder_releases where id = any($1)',
        [releaseIds],
      )
    : [];
  return toStoreView(
    store,
    steps,
    creator[0]?.email ?? null,
    new Map(releases.map((row) => [row.id, row.version])),
  );
}
