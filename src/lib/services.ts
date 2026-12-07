import { BUCKET_ENV, REDIS_ENV, envValue, listEnvRows, writeEnv } from './env';
import { checkBucket, type BucketCheck, type BucketConfig } from './provision/s3';
import { checkRedis, type RedisCheck } from './provision/redis';
import type { StoreRow } from './stores';

/**
 * The shop's file storage (an S3-compatible bucket for product images and the logo)
 * and Redis. Both are saved as backend environment variables, under the names the
 * backend's medusa-config.ts reads, and take effect when the backend is restarted.
 */

export interface ServicesView {
  bucket: (Omit<BucketConfig, 'secretAccessKey'> & { hasSecret: boolean }) | null;
  redis: { host: string; cache: boolean } | null;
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
  const rows = await listEnvRows(storeId, 'backend');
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
      ? { host: redisHost, cache: envValue(rows, 'MEDUSA_FF_CACHING') === 'true' }
      : null,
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

export async function testRedis(store: StoreRow, url: string | undefined): Promise<RedisCheck> {
  const saved = envValue(await listEnvRows(store.id, 'backend'), 'REDIS_URL');
  const target = url?.trim() || saved;
  if (!target) return { ok: false, error: 'Enter the Redis connection string.' };
  return checkRedis(target);
}

/** Checks Redis, then saves it. With `cache`, the backend also caches store queries in it. */
export async function saveRedis(
  store: StoreRow,
  url: string | undefined,
  cache: boolean,
): Promise<RedisCheck> {
  const check = await testRedis(store, url);
  if (!check.ok) return check;
  await writeEnv(store, 'backend', {
    ...(url?.trim() ? { REDIS_URL: { value: url.trim(), secret: true } } : {}),
    MEDUSA_FF_CACHING: cache ? { value: 'true', secret: false } : null,
  });
  return check;
}

export async function removeRedis(store: StoreRow): Promise<void> {
  await writeEnv(store, 'backend', Object.fromEntries(REDIS_ENV.map((name) => [name, null])));
}
