import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { requireEnv } from './settings';

/**
 * The builder's own database: team accounts, saved database servers, stores and each
 * store's setup steps.
 * Tables are created on first use, so a new environment needs only an empty database.
 */
const SCHEMA = `
create table if not exists builder_users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  created_at timestamptz not null default now()
);

create table if not exists builder_sessions (
  token_hash text primary key,
  user_id uuid not null references builder_users(id) on delete cascade,
  expires_at timestamptz not null
);

create table if not exists builder_stores (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references builder_users(id) on delete cascade,
  name text not null,
  slug text not null unique,
  theme text not null,
  region text not null,
  contact_email text not null,
  status text not null default 'provisioning',
  database_url_enc text not null,
  database_ca_cert text,
  backend_url text,
  publishable_key text,
  admin_email text,
  admin_password_enc text,
  storefront_url text,
  vercel_project_id text,
  custom_domain text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Database servers the team owns. A new shop gets its own database created on one of them.
create table if not exists builder_database_servers (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  url_enc text not null,
  ca_cert text,
  region text not null,
  created_by uuid references builder_users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- Code uploaded by developers. A backend release becomes a container image; a storefront
-- release is deployed to Vercel as files. Shops pick which release of each kind they run.
create table if not exists builder_releases (
  id uuid primary key,
  kind text not null,
  version text not null,
  notes text,
  object_name text not null,
  size_bytes bigint,
  status text not null default 'uploading',
  detail text,
  image text,
  build_id text,
  info jsonb not null default '{}',
  created_by uuid references builder_users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- Versions are unique per project (e.g. electro-frontend 1.0.0 and atelier-frontend 1.0.0
-- can both exist), which is checked once the archive has been read.
alter table builder_releases drop constraint if exists builder_releases_kind_version_key;

-- Added after the first version; kept as separate statements so existing databases get them too.
alter table builder_stores add column if not exists paused boolean not null default false;
alter table builder_stores add column if not exists database_server_id uuid references builder_database_servers(id) on delete set null;
alter table builder_stores add column if not exists create_database boolean not null default false;
alter table builder_stores add column if not exists backend_release_id uuid references builder_releases(id) on delete set null;
alter table builder_stores add column if not exists storefront_release_id uuid references builder_releases(id) on delete set null;
-- The shop's own settings (name, logo, contact, SEO…), laid over the theme's store.config.ts.
alter table builder_stores add column if not exists config jsonb not null default '{}';

-- The shop's own environment variables, for its backend or its storefront. Values are encrypted.
create table if not exists builder_store_env (
  store_id uuid not null references builder_stores(id) on delete cascade,
  target text not null,
  name text not null,
  value_enc text not null,
  secret boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (store_id, target, name)
);

-- What setup loads into a new shop: 'markets' (regions, taxonomy, promotions), 'demo'
-- (that plus demo products, customers and reviews) or 'none'.
alter table builder_stores add column if not exists catalog text not null default 'markets';

-- The shop's database number on this server's shared Redis (null = none, or its own Redis).
-- Database 0 is never handed out; each number belongs to one shop at a time.
alter table builder_stores add column if not exists redis_db int;
create unique index if not exists builder_stores_redis_db on builder_stores (redis_db) where redis_db is not null;

-- A database move in progress: where the shop's data comes from, so the setup machinery can
-- copy it (and put the shop back on the old database if the copy fails).
alter table builder_stores add column if not exists pending_move jsonb;

create table if not exists builder_store_steps (
  store_id uuid not null references builder_stores(id) on delete cascade,
  key text not null,
  position int not null,
  status text not null default 'pending',
  detail text,
  data jsonb not null default '{}',
  started_at timestamptz,
  finished_at timestamptz,
  primary key (store_id, key)
);

-- Shops created before the catalog step existed: record it as not part of their setup.
insert into builder_store_steps (store_id, key, position, status, detail, finished_at)
select s.id, 'catalog', 100, 'done', 'Not part of setup when this shop was created.', now()
  from builder_stores s
 where not exists (select 1 from builder_store_steps t where t.store_id = s.id and t.key = 'catalog');
`;

interface BuilderDb {
  pool: Pool;
  ready: Promise<void>;
}

// One pool per process, kept across hot reloads in development.
const globalForDb = globalThis as unknown as { __builderDb?: BuilderDb };

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function createDb(): BuilderDb {
  const url = new URL(requireEnv('BUILDER_DATABASE_URL'));
  const plain = LOCAL_HOSTS.has(url.hostname) || url.searchParams.get('sslmode') === 'disable';
  // A `sslmode` in the URL makes the driver build its own TLS settings and ignore `ssl` below.
  url.searchParams.delete('sslmode');

  const pool = new Pool({
    connectionString: url.toString(),
    max: 5,
    ssl: plain
      ? undefined
      : { ca: process.env.BUILDER_DATABASE_CA_CERT || undefined, rejectUnauthorized: true },
  });
  const ready = pool.query(SCHEMA).then(() => undefined);
  return { pool, ready };
}

export async function getPool(): Promise<Pool> {
  const db = (globalForDb.__builderDb ??= createDb());
  try {
    await db.ready;
  } catch (error) {
    // Let the next request try again (the database may simply not be up yet).
    globalForDb.__builderDb = undefined;
    await db.pool.end().catch(() => undefined);
    throw error;
  }
  return db.pool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const pool = await getPool();
  const result = await pool.query<T>(sql, params);
  return result.rows;
}

export async function withClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const pool = await getPool();
  const client = await pool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}
