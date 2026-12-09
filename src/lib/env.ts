import { decrypt, encrypt, sha256 } from './crypto';
import { query } from './db';
import * as runtime from './provision/runtime';
import { envSecretName, resourceNames } from './provision/names';
import type { StoreRow } from './stores';

/**
 * A shop's own environment variables, on top of the ones the builder manages itself.
 * They live in the builder (encrypted) and are written to the backend container or Vercel
 * (storefront) whenever the shop is deployed or the team applies a change, so they
 * survive every redeploy and version change.
 *
 * Backend variables marked secret are kept in the encrypted secret store and read when
 * the container starts; the others are plain container variables.
 */

export type EnvTarget = 'backend' | 'storefront';

/** Set by the builder itself; shown read-only. */
export const MANAGED_ENV: Record<EnvTarget, ReadonlySet<string>> = {
  backend: new Set([
    'DATABASE_URL',
    'DATABASE_CA_CERT',
    'JWT_SECRET',
    'COOKIE_SECRET',
    'DATABASE_POOL_MAX',
    'DATABASE_POOL_MIN',
    'STORE_NAME',
    'STORE_THEME',
    'STORE_CORS',
    'ADMIN_CORS',
    'AUTH_CORS',
    'RESTARTED_AT',
    'CONFIG_FINGERPRINT',
    'PORT',
    'NODE_ENV',
  ]),
  storefront: new Set([
    'MEDUSA_BACKEND_URL',
    'NEXT_PUBLIC_MEDUSA_BACKEND_URL',
    'NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY',
    'NEXT_PUBLIC_STORE_CONFIG_OVERRIDES',
  ]),
};

/** Backend variables owned by the File storage and Redis forms rather than the free-form list. */
export const BUCKET_ENV = [
  'S3_ENDPOINT',
  'S3_BUCKET',
  'S3_REGION',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'S3_FILE_URL',
  'S3_PREFIX',
  'S3_FORCE_PATH_STYLE',
  'S3_ACL',
] as const;
export const REDIS_ENV = ['REDIS_URL', 'CACHE_REDIS_URL', 'MEDUSA_FF_CACHING'] as const;
const SERVICE_ENV = new Set<string>([...BUCKET_ENV, ...REDIS_ENV]);

export const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,127}$/;

export interface EnvRow {
  target: EnvTarget;
  name: string;
  value: string;
  secret: boolean;
}

export async function listEnvRows(storeId: string, target?: EnvTarget): Promise<EnvRow[]> {
  const rows = await query<{ target: EnvTarget; name: string; value_enc: string; secret: boolean }>(
    `select target, name, value_enc, secret from builder_store_env
      where store_id = $1 ${target ? 'and target = $2' : ''} order by name`,
    target ? [storeId, target] : [storeId],
  );
  return rows.map((row) => ({
    target: row.target,
    name: row.name,
    value: decrypt(row.value_enc),
    secret: row.secret,
  }));
}

export interface EnvVariableView {
  name: string;
  /** Null for secret values: they are never sent back to the browser. */
  value: string | null;
  secret: boolean;
}

export interface EnvView {
  backend: EnvVariableView[];
  storefront: EnvVariableView[];
  managed: Record<EnvTarget, string[]>;
}

/** The free-form variables for the Environment page (the forms show bucket and Redis). */
export async function envView(storeId: string): Promise<EnvView> {
  const rows = await listEnvRows(storeId);
  const view = (target: EnvTarget) =>
    rows
      .filter(
        (row) => row.target === target && !(target === 'backend' && SERVICE_ENV.has(row.name)),
      )
      .map((row) => ({ name: row.name, value: row.secret ? null : row.value, secret: row.secret }));
  return {
    backend: view('backend'),
    storefront: view('storefront'),
    managed: { backend: [...MANAGED_ENV.backend], storefront: [...MANAGED_ENV.storefront] },
  };
}

/**
 * Writes or removes variables. `null` removes one. For a secret variable whose value
 * is left out, the stored value is kept (the browser never sees it to send it back).
 */
export async function writeEnv(
  store: StoreRow,
  target: EnvTarget,
  changes: Record<string, { value?: string; secret: boolean } | null>,
): Promise<void> {
  const current = new Map((await listEnvRows(store.id, target)).map((row) => [row.name, row]));

  // Check every change before writing any, so a refused request changes nothing.
  const writes: Array<{ name: string; value: string; secret: boolean }> = [];
  const removals: string[] = [];
  for (const [name, change] of Object.entries(changes)) {
    if (!ENV_NAME.test(name))
      throw new Error(
        `"${name}" is not a valid variable name. Use capital letters, digits and underscores.`,
      );
    if (MANAGED_ENV[target].has(name))
      throw new Error(`${name} is set by the builder and cannot be changed here.`);
    if (change === null) {
      removals.push(name);
      continue;
    }
    const value =
      change.value ??
      (change.secret && current.get(name)?.secret ? current.get(name)?.value : undefined);
    if (value === undefined) throw new Error(`Enter a value for ${name}.`);
    writes.push({ name, value, secret: change.secret });
  }

  for (const { name, value, secret } of writes) {
    if (target === 'backend' && secret) {
      await runtime.putSecret(envSecretName(store.slug, name), value, {
        labels: { store: store.slug },
      });
    }
    await query(
      `insert into builder_store_env (store_id, target, name, value_enc, secret) values ($1, $2, $3, $4, $5)
       on conflict (store_id, target, name) do update set value_enc = excluded.value_enc, secret = excluded.secret, updated_at = now()`,
      [store.id, target, name, encrypt(value), secret],
    );
  }
  for (const name of removals) {
    await query('delete from builder_store_env where store_id = $1 and target = $2 and name = $3', [
      store.id,
      target,
      name,
    ]);
    if (target === 'backend' && current.get(name)?.secret) {
      await runtime.deleteSecret(envSecretName(store.slug, name)).catch(() => false);
    }
  }
}

/**
 * Replaces the free-form list of one target with `variables`; variables owned by the
 * bucket and Redis forms are left alone. Returns the names that were removed.
 */
export async function replaceCustomEnv(
  store: StoreRow,
  target: EnvTarget,
  variables: Array<{ name: string; value?: string; secret: boolean }>,
): Promise<string[]> {
  const keep = new Set(variables.map((variable) => variable.name));
  if (keep.size !== variables.length) throw new Error('A variable name appears twice.');
  const current = await listEnvRows(store.id, target);
  const removed = current
    .filter((row) => !keep.has(row.name) && !(target === 'backend' && SERVICE_ENV.has(row.name)))
    .map((row) => row.name);
  await writeEnv(store, target, {
    ...Object.fromEntries(removed.map((name) => [name, null])),
    ...Object.fromEntries(variables.map(({ name, value, secret }) => [name, { value, secret }])),
  });
  return removed;
}

/** Environment of the store's backend service and setup job: the builder's own variables plus the shop's. */
export async function backendEnv(store: StoreRow): Promise<runtime.EnvVar[]> {
  const names = resourceNames(store.slug);
  const own = await listEnvRows(store.id, 'backend');
  // Secrets are passed by name, so a new database URL or Redis URL would look like no
  // change at all. This hash of their values (never the values) makes it one, and the
  // backend restarts with them.
  const fingerprint = sha256(
    JSON.stringify([
      decrypt(store.database_url_enc),
      store.database_ca_cert ?? '',
      ...own.filter((row) => row.secret).map((row) => [row.name, row.value]),
    ]),
  ).slice(0, 16);
  return [
    runtime.plainEnv('CONFIG_FINGERPRINT', fingerprint),
    runtime.secretEnv('DATABASE_URL', names.databaseUrlSecret),
    ...(store.database_ca_cert
      ? [runtime.secretEnv('DATABASE_CA_CERT', names.databaseCaSecret)]
      : []),
    runtime.secretEnv('JWT_SECRET', names.jwtSecret),
    runtime.secretEnv('COOKIE_SECRET', names.cookieSecret),
    runtime.plainEnv('DATABASE_POOL_MAX', '6'),
    runtime.plainEnv('DATABASE_POOL_MIN', '2'),
    // Available to migration and seed scripts, so they can set up data that fits the theme.
    runtime.plainEnv('STORE_NAME', store.name),
    runtime.plainEnv('STORE_THEME', store.theme),
    ...own.map((row) =>
      row.secret
        ? runtime.secretEnv(row.name, envSecretName(store.slug, row.name))
        : runtime.plainEnv(row.name, row.value),
    ),
  ];
}

/** Origins the backend must accept, once the storefront (and any custom domain) is known. */
export function corsEnv(
  store: Pick<StoreRow, 'backend_url' | 'storefront_url' | 'custom_domain'>,
): Record<string, string> {
  const storefronts = [
    store.storefront_url,
    store.custom_domain ? `https://${store.custom_domain}` : null,
  ].filter((origin): origin is string => Boolean(origin));
  const backend = store.backend_url ?? '';
  return {
    STORE_CORS: storefronts.join(','),
    ADMIN_CORS: backend,
    AUTH_CORS: [...storefronts, backend].filter(Boolean).join(','),
  };
}

/** The CORS variables a running service has now, so an update does not drop them. */
export function corsFrom(service: runtime.RunService): runtime.EnvVar[] {
  return (service.template.containers[0]?.env ?? []).filter((entry) =>
    ['STORE_CORS', 'ADMIN_CORS', 'AUTH_CORS'].includes(entry.name),
  );
}

/** Order-insensitive comparison of two environments. */
export function sameEnv(a: runtime.EnvVar[], b: runtime.EnvVar[]): boolean {
  const key = (env: runtime.EnvVar[]) =>
    JSON.stringify(
      env
        .filter((entry) => entry.name !== 'RESTARTED_AT')
        .map((entry) => [
          entry.name,
          'value' in entry ? entry.value : `secret:${entry.valueSource.secretKeyRef.secret}`,
        ])
        .sort(),
    );
  return key(a) === key(b);
}

/** The shop's own storefront variables, as Vercel takes them. */
export async function storefrontOwnEnv(
  storeId: string,
): Promise<Array<{ key: string; value: string }>> {
  return (await listEnvRows(storeId, 'storefront')).map((row) => ({
    key: row.name,
    value: row.value,
  }));
}

/** Reads one service variable the shop has set (bucket or Redis settings), or undefined. */
export function envValue(rows: EnvRow[], name: string): string | undefined {
  return rows.find((row) => row.name === name)?.value;
}
