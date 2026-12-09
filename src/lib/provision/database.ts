import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Client, type ClientConfig } from 'pg';

/**
 * Checks on the database an owner brings. They run from the builder, but they are
 * written to predict what the store's backend will meet in its container: the same TLS
 * rules as apps/backend/medusa-config.ts, and no IPv6.
 */

export interface DatabaseCheck {
  ok: boolean;
  /** Why the database cannot be used, in words the owner can act on. */
  error?: string;
  warnings: string[];
  host?: string;
  database?: string;
  version?: string;
  tables?: number;
  /** True when the database already holds a Medusa schema (migrations will update it). */
  hasMedusaSchema?: boolean;
  /** For a saved server: the shop's database does not exist yet and setup will create it. */
  willCreate?: boolean;
  roundTripMs?: number;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'host.docker.internal']);

export function parseDatabaseUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(
      'This is not a valid connection string. It should look like postgresql://user:password@host:5432/database',
    );
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('The connection string must start with postgresql://');
  }
  if (!url.hostname || !url.username || url.pathname.length < 2) {
    throw new Error('The connection string needs a user, a host and a database name.');
  }
  return url;
}

/** Connection settings matching the backend: TLS with verification for every non-local host. */
export function clientConfig(rawUrl: string, caCert?: string | null): ClientConfig {
  const url = parseDatabaseUrl(rawUrl);
  const plain = LOCAL_HOSTS.has(url.hostname) || url.searchParams.get('sslmode') === 'disable';
  // A `sslmode` in the URL makes the driver build its own TLS settings and drop the CA below.
  url.searchParams.delete('sslmode');
  return {
    connectionString: url.toString(),
    ssl: plain ? undefined : { ca: caCert?.trim() || undefined, rejectUnauthorized: true },
    connectionTimeoutMillis: 15_000,
    query_timeout: 20_000,
  };
}

/** NAT64 networks hand out synthetic IPv6 addresses (64:ff9b::/96) for IPv4-only hosts. */
const isRealIpv6 = (address: string, family: number) =>
  family === 6 && !address.toLowerCase().startsWith('64:ff9b:');

async function hostProblem(host: string): Promise<string | undefined> {
  // Store backends run in containers on this server: private addresses and the Docker
  // network's names (framework-postgres) work, but localhost would be the container itself.
  if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
    return 'Inside the store backend container, localhost is the container itself. Use framework-postgres for the database on this server, or host.docker.internal for one installed directly on it.';
  }
  if (isIP(host)) {
    return isIP(host) === 6
      ? 'The store backend cannot reach IPv6-only addresses. Use an IPv4 address or hostname.'
      : undefined;
  }
  try {
    const addresses = await lookup(host, { all: true });
    if (
      addresses.length > 0 &&
      addresses.every((entry) => isRealIpv6(entry.address, entry.family))
    ) {
      return host.endsWith('.supabase.co')
        ? 'This Supabase address is IPv6-only and the store backend cannot reach it. In Supabase, open Connect and copy the "Session pooler" connection string instead.'
        : 'This host only has an IPv6 address and the store backend cannot reach it. Use a connection string with an IPv4 host.';
    }
  } catch {
    return `The host "${host}" could not be found. Check the connection string for typos.`;
  }
  return undefined;
}

function describeConnectionError(error: unknown): string {
  const { code, message } = error as { code?: string; message?: string };
  const text = message ?? String(error);
  if (
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    /self[- ]signed|unable to verify/i.test(text)
  ) {
    return "The database's TLS certificate is signed by a private authority. Paste its CA certificate below (Supabase, Aiven and Cloud SQL let you download it).";
  }
  if (/does not support SSL/i.test(text)) {
    return 'The database does not accept TLS connections. The store backend only connects over TLS; enable SSL on the database.';
  }
  if (code === '28P01' || /password authentication failed/i.test(text))
    return 'The user name or password is wrong.';
  if (code === '3D000') return 'That database name does not exist on the server.';
  if (code === 'ETIMEDOUT' || /timeout/i.test(text))
    return 'The database did not answer in time. Check that it accepts connections from the internet.';
  if (code === 'ECONNREFUSED')
    return 'The database refused the connection. Check the host and port.';
  return `Could not connect: ${text}`;
}

export async function checkDatabase(
  rawUrl: string,
  caCert?: string | null,
): Promise<DatabaseCheck> {
  const warnings: string[] = [];
  let url: URL;
  try {
    url = parseDatabaseUrl(rawUrl);
  } catch (error) {
    return { ok: false, error: (error as Error).message, warnings };
  }

  const problem = await hostProblem(url.hostname);
  if (problem) return { ok: false, error: problem, warnings, host: url.hostname };

  const client = new Client(clientConfig(rawUrl, caCert));
  // A dropped connection must not crash the process while the client is idle.
  client.on('error', () => undefined);
  try {
    await client.connect();
  } catch (error) {
    return { ok: false, error: describeConnectionError(error), warnings, host: url.hostname };
  }

  try {
    const info = await client.query<{
      version: string;
      database: string;
      tables: string;
      medusa: boolean;
      can_create: boolean;
    }>(
      `select current_setting('server_version') as version,
              current_database() as database,
              (select count(*) from information_schema.tables where table_schema = 'public') as tables,
              to_regclass('public.mikro_orm_migrations') is not null as medusa,
              has_schema_privilege(current_user, 'public', 'CREATE') as can_create`,
    );
    const row = info.rows[0];
    if (!row.can_create) {
      return {
        ok: false,
        error:
          'This database user may not create tables in the public schema, so migrations would fail.',
        warnings,
        host: url.hostname,
      };
    }

    const samples: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const started = performance.now();
      await client.query('select 1');
      samples.push(performance.now() - started);
    }
    samples.sort((a, b) => a - b);

    const tables = Number(row.tables);
    if (row.medusa) {
      warnings.push(
        'This database already contains a Medusa store. Its data is kept; migrations only bring the schema up to date.',
      );
    } else if (tables > 0) {
      warnings.push(
        `This database already has ${tables} tables that are not from Medusa. A dedicated, empty database is safer.`,
      );
    }
    if (Number.parseInt(row.version, 10) < 15) {
      warnings.push(
        `PostgreSQL ${row.version} is old. Medusa is tested against PostgreSQL 15 and newer.`,
      );
    }

    return {
      ok: true,
      warnings,
      host: url.hostname,
      database: row.database,
      version: row.version,
      tables,
      hasMedusaSchema: row.medusa,
      roundTripMs: Math.round(samples[2]),
    };
  } catch (error) {
    return {
      ok: false,
      error: `Connected, but a test query failed: ${(error as Error).message}`,
      warnings,
      host: url.hostname,
    };
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function withStoreDatabase<T>(
  rawUrl: string,
  caCert: string | null | undefined,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client(clientConfig(rawUrl, caCert));
  client.on('error', () => undefined);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/**
 * Checks a server the team wants to save: it must be usable like any store database,
 * and its user must be allowed to create the per-shop databases.
 */
export async function checkDatabaseServer(
  rawUrl: string,
  caCert?: string | null,
): Promise<DatabaseCheck> {
  const base = await checkDatabase(rawUrl, caCert);
  if (!base.ok) return base;
  const allowed = await withStoreDatabase(rawUrl, caCert, async (client) => {
    const result = await client.query<{ allowed: boolean }>(
      'select (rolcreatedb or rolsuper) as allowed from pg_roles where rolname = current_user',
    );
    return result.rows[0]?.allowed ?? false;
  });
  if (!allowed) {
    return {
      ...base,
      ok: false,
      error:
        'This database user is not allowed to create databases, so the builder could not make one per shop. Use a user with the CREATEDB right.',
    };
  }
  // What the connected database holds says nothing about the shops' own databases.
  return { ...base, warnings: [] };
}

// A database name is an identifier and cannot be sent as a query parameter, so it is
// only ever built from a validated shop address.
const DATABASE_NAME = /^[a-z][a-z0-9_]{0,62}$/;

export async function databaseExists(
  serverUrl: string,
  caCert: string | null | undefined,
  name: string,
): Promise<boolean> {
  return withStoreDatabase(serverUrl, caCert, async (client) => {
    const result = await client.query('select 1 from pg_database where datname = $1', [name]);
    return (result.rowCount ?? 0) > 0;
  });
}

/** Creates the shop's database on a saved server unless it is already there. */
export async function ensureDatabase(
  serverUrl: string,
  caCert: string | null | undefined,
  name: string,
): Promise<'created' | 'exists'> {
  if (!DATABASE_NAME.test(name)) throw new Error(`"${name}" is not a usable database name.`);
  return withStoreDatabase(serverUrl, caCert, async (client) => {
    const found = await client.query('select 1 from pg_database where datname = $1', [name]);
    if ((found.rowCount ?? 0) > 0) return 'exists';
    await client.query(`create database "${name}"`);
    return 'created';
  });
}

/** The publishable key the backend's initial seed created; storefronts send it with every request. */
export async function readPublishableKey(
  rawUrl: string,
  caCert?: string | null,
): Promise<string | null> {
  return withStoreDatabase(rawUrl, caCert, async (client) => {
    const result = await client.query<{ token: string }>(
      `select token from api_key where type = 'publishable' and revoked_at is null and deleted_at is null order by created_at limit 1`,
    );
    return result.rows[0]?.token ?? null;
  });
}

export async function adminUserExists(
  rawUrl: string,
  caCert: string | null | undefined,
  email: string,
): Promise<boolean> {
  return withStoreDatabase(rawUrl, caCert, async (client) => {
    const result = await client.query(
      'select 1 from "user" where lower(email) = lower($1) and deleted_at is null limit 1',
      [email],
    );
    return (result.rowCount ?? 0) > 0;
  });
}
