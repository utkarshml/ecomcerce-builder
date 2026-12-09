import { BUCKET_ENV, REDIS_ENV, envValue, listEnvRows, writeEnv } from './env';
import { checkBucket, type BucketCheck, type BucketConfig } from './provision/s3';
import { query } from './db';
import { checkRedis, copyRedis, type RedisCheck } from './provision/redis';
import { server } from './settings';
import { findStore, type StoreRow } from './stores';

/**
 * The shop's file storage (an S3-compatible bucket for product images and the logo)
 * and Redis. Both are saved as backend environment variables, under the names the
 * backend's medusa-config.ts reads, and take effect when the backend is restarted.
 */

export interface ServicesView {
  bucket: (Omit<BucketConfig, 'secretAccessKey'> & { hasSecret: boolean }) | null;
  redis: { mode: RedisMode; host: string; database: number | null; cache: boolean } | null;
  /** This server's Redis can be offered (SHARED_REDIS_URL is set). */
  sharedRedis: boolean;
}

export async function bucketConfig(storeId: string): Promise<BucketConfig | null> {
  const rows = await listEnvRows(storeId, 'backend');
  const bucket = envValue(rows, 'S3_BUCKET');
  if (!bucket) return null;
  return {
    endpoint: envValue(rows, 'S3_ENDPOINT') || undefined,
    bucket,
    region: envValue(rows, 'S3_REGION') || 'auto',
    accessKeyId: envValue(rows, 'S3_ACCESS_KEY_ID') ?? '',
    secretAccessKey: envValue(rows, 'S3_SECRET_ACCESS_KEY') ?? '',
    fileUrl: envValue(rows, 'S3_FILE_URL') ?? '',
    prefix: envValue(rows, 'S3_PREFIX') || undefined,
    forcePathStyle: envValue(rows, 'S3_FORCE_PATH_STYLE') === 'true',
    aclNone: envValue(rows, 'S3_ACL') === 'none',
  };
}

export async function servicesView(storeId: string): Promise<ServicesView> {
  const [rows, store] = await Promise.all([listEnvRows(storeId, 'backend'), findStore(storeId)]);
  const sharedDatabase = store?.redis_db ?? null;
  const bucket = await bucketConfig(storeId);
  const redisUrl = envValue(rows, 'REDIS_URL');
  let redisHost = '';
  try {
    redisHost = redisUrl ? new URL(redisUrl).host : '';
  } catch {
    redisHost = 'unknown';
  }
  return {
    bucket: bucket
      ? ({
          ...bucket,
          secretAccessKey: undefined,
          hasSecret: Boolean(bucket.secretAccessKey),
        } as ServicesView['bucket'])
      : null,
    redis: redisUrl
      ? {
          mode: sharedDatabase !== null ? 'shared' : 'external',
          host: redisHost,
          database: sharedDatabase,
          cache: envValue(rows, 'MEDUSA_FF_CACHING') === 'true',
        }
      : null,
    sharedRedis: Boolean(server.sharedRedisUrl()),
  };
}

/** Fills in a secret key left empty in the form with the one already saved. */
async function withSavedSecret(storeId: string, config: BucketConfig): Promise<BucketConfig> {
  if (config.secretAccessKey) return config;
  const saved = await bucketConfig(storeId);
  return { ...config, secretAccessKey: saved?.secretAccessKey ?? '' };
}

export async function testBucket(store: StoreRow, input: BucketConfig): Promise<BucketCheck> {
  const config = await withSavedSecret(store.id, input);
  if (!config.secretAccessKey) return { ok: false, error: 'Enter the secret access key.' };
  return checkBucket(config);
}

/** Checks the bucket, then saves it as the shop's file storage. */
export async function saveBucket(store: StoreRow, input: BucketConfig): Promise<BucketCheck> {
  const config = await withSavedSecret(store.id, input);
  const check = await testBucket(store, config);
  if (!check.ok) return check;
  const plain = (value: string | undefined) => (value ? { value, secret: false } : null);
  await writeEnv(store, 'backend', {
    S3_ENDPOINT: plain(config.endpoint),
    S3_BUCKET: plain(config.bucket),
    S3_REGION: plain(config.region),
    S3_ACCESS_KEY_ID: plain(config.accessKeyId),
    S3_SECRET_ACCESS_KEY: { value: config.secretAccessKey, secret: true },
    S3_FILE_URL: plain(config.fileUrl),
    S3_PREFIX: plain(config.prefix),
    S3_FORCE_PATH_STYLE: config.forcePathStyle ? { value: 'true', secret: false } : null,
    S3_ACL: config.aclNone ? { value: 'none', secret: false } : null,
  });
  return check;
}

export async function removeBucket(store: StoreRow): Promise<void> {
  await writeEnv(store, 'backend', Object.fromEntries(BUCKET_ENV.map((name) => [name, null])));
}

// --- Redis --------------------------------------------------------------------------------
//
// A shop uses either this server's shared Redis, on a database number of its own that the
// builder hands out (so no two shops ever see each other's cache or queues), or a Redis
// of its own given as a connection string.

export type RedisMode = 'shared' | 'external';

/** The shared Redis URL for one database number. */
const sharedUrl = (database: number) => `${server.sharedRedisUrl()}/${database}`;

/**
 * Hands the shop a free database number on the shared Redis (keeps the one it has).
 * Returns null when every number is taken.
 */
async function assignRedisDatabase(store: StoreRow): Promise<{ database: number; fresh: boolean } | null> {
  if (store.redis_db !== null) return { database: store.redis_db, fresh: false };
  const last = server.sharedRedisDatabases() - 1;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const rows = await query<{ redis_db: number | null }>(
        `update builder_stores
            set redis_db = (select min(n) from generate_series(1, $2::int) n
                             where n not in (select redis_db from builder_stores where redis_db is not null))
          where id = $1 and redis_db is null
          returning redis_db`,
        [store.id, last],
      );
      const database = rows[0]?.redis_db ?? null;
      if (database === null) {
        const current = await query<{ redis_db: number | null }>(
          'select redis_db from builder_stores where id = $1',
          [store.id],
        );
        const existing = current[0]?.redis_db ?? null;
        return existing === null ? null : { database: existing, fresh: false };
      }
      return { database, fresh: true };
    } catch (error) {
      // Two shops picked the same number at once; the unique index refused one. Try again.
      if ((error as { code?: string }).code !== '23505') throw error;
    }
  }
  throw new Error('Could not reserve a Redis database number. Try again.');
}

/** Empties the shop's database on the shared Redis and gives the number back. */
export async function releaseSharedRedis(store: StoreRow): Promise<void> {
  if (store.redis_db === null) return;
  const base = server.sharedRedisUrl();
  if (base) {
    const flushed = await checkRedis(sharedUrl(store.redis_db), { flush: true });
    if (!flushed.ok)
      throw new Error(`Could not empty Redis database ${store.redis_db}: ${flushed.error}`);
  }
  await query('update builder_stores set redis_db = null where id = $1', [store.id]);
}

export async function testRedis(
  store: StoreRow,
  mode: RedisMode,
  url: string | undefined,
): Promise<RedisCheck> {
  if (mode === 'shared') {
    const base = server.sharedRedisUrl();
    if (!base) return { ok: false, error: "This server's Redis is not set up (SHARED_REDIS_URL)." };
    return checkRedis(store.redis_db !== null ? sharedUrl(store.redis_db) : base);
  }
  const saved = store.redis_db === null ? envValue(await listEnvRows(store.id, 'backend'), 'REDIS_URL') : undefined;
  const target = url?.trim() || saved;
  if (!target) return { ok: false, error: 'Enter the Redis connection string.' };
  return checkRedis(target);
}

/** Copies the shop's current Redis data into `target`, when it has some and asked to. */
async function carryOver(
  previous: string | undefined,
  target: string,
  copy: boolean,
): Promise<RedisCheck | { ok: true; copied?: number }> {
  if (!copy || !previous || previous === target) return { ok: true };
  return copyRedis(previous, target);
}

/**
 * Connects the shop to Redis and saves it. `shared` uses a database number of its own on
 * this server's Redis; `external` uses the connection string given. With `cache`, the
 * backend also caches store queries in it. With `copy`, the keys in the shop's current
 * Redis are copied to the new one first (the old one is only read, then let go).
 */
export async function saveRedis(
  store: StoreRow,
  mode: RedisMode,
  url: string | undefined,
  cache: boolean,
  copy = false,
): Promise<RedisCheck> {
  const previous = envValue(await listEnvRows(store.id, 'backend'), 'REDIS_URL');
  if (mode === 'shared') {
    if (!server.sharedRedisUrl())
      return { ok: false, error: "This server's Redis is not set up (SHARED_REDIS_URL)." };
    const assigned = await assignRedisDatabase(store);
    if (!assigned) {
      return {
        ok: false,
        error: `All ${server.sharedRedisDatabases() - 1} Redis databases on this server are in use. Raise SHARED_REDIS_DATABASES (and Redis's databases setting), or use an external Redis.`,
      };
    }
    // A number that was just handed out may hold leftovers from a deleted shop: start empty.
    const target = sharedUrl(assigned.database);
    const check = await checkRedis(target, { flush: assigned.fresh });
    if (!check.ok) {
      if (assigned.fresh) await query('update builder_stores set redis_db = null where id = $1', [store.id]);
      return check;
    }
    const carried = await carryOver(previous, target, copy);
    if (!carried.ok) {
      if (assigned.fresh) await releaseSharedRedis({ ...store, redis_db: assigned.database });
      return carried;
    }
    await writeEnv(store, 'backend', {
      REDIS_URL: { value: target, secret: true },
      MEDUSA_FF_CACHING: cache ? { value: 'true', secret: false } : null,
    });
    return { ...check, copied: carried.copied };
  }

  // Leaving the shared Redis for one of its own: the URL must be given again.
  if (store.redis_db !== null && !url?.trim())
    return { ok: false, error: 'Enter the connection string of the Redis to use.' };
  const check = await testRedis(store, 'external', url);
  if (!check.ok) return check;
  const carried = await carryOver(previous, url?.trim() || previous!, copy);
  if (!carried.ok) return carried;
  await writeEnv(store, 'backend', {
    ...(url?.trim() ? { REDIS_URL: { value: url.trim(), secret: true } } : {}),
    MEDUSA_FF_CACHING: cache ? { value: 'true', secret: false } : null,
  });
  await releaseSharedRedis(store);
  return { ...check, copied: carried.copied };
}

export async function removeRedis(store: StoreRow): Promise<void> {
  await writeEnv(store, 'backend', Object.fromEntries(REDIS_ENV.map((name) => [name, null])));
  await releaseSharedRedis(store);
}
