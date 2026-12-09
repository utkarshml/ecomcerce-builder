/**
 * Builder configuration, read from the environment (see .env.example).
 * Values are read when used, so a missing one fails the action that needs it with
 * the variable's name instead of failing the whole app at start.
 */

export function optionalEnv(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

export function requireEnv(name: string): string {
  const value = optionalEnv(name);
  if (!value) {
    throw new Error(`${name} is not set. See .env.example.`);
  }
  return value;
}

/** Where store backends run: Docker containers on the server the builder runs on. */
export const server = {
  /** Release archives, build logs, job definitions and the stores' secrets. */
  dataDir: () => optionalEnv('BUILDER_DATA_DIR') ?? '/data',
  dockerSocket: () => optionalEnv('DOCKER_SOCKET') ?? '/var/run/docker.sock',
  /** Docker network shared by the builder, the database, Redis, the proxy and every store backend. */
  network: () => optionalEnv('DOCKER_NETWORK') ?? 'framework',
  /** The only "region": everything runs on this server. */
  defaultRegion: () => 'local',
  /** Image new store backends run when no backend release is chosen. */
  image: () => optionalEnv('BACKEND_IMAGE'),
  /** Local repository backend releases are tagged in, e.g. framework-backend:release-1a2b3c4d. */
  imageRepository: () => optionalEnv('BACKEND_IMAGE_REPOSITORY') ?? 'framework-backend',
  /**
   * Public address of a store's backend; `{slug}` is replaced by the store's address, e.g.
   * https://{slug}-api.example.com. The Cloudflare tunnel sends those hosts to the proxy.
   */
  backendUrl: (slug: string) =>
    requireEnv('BACKEND_URL_TEMPLATE').replace(/\{slug\}/g, slug).replace(/\/+$/, ''),
  /** Port the backend listens on inside its container (passed to it as PORT). */
  backendPort: () => Number(optionalEnv('BACKEND_PORT') ?? 9000),
  backendMemory: () => optionalEnv('BACKEND_MEMORY') ?? '2g',
  backendCpus: () => Number(optionalEnv('BACKEND_CPUS') ?? 1),
  /**
   * This server's Redis, shared by the shops: each gets its own database number on it,
   * e.g. redis://default:password@framework-redis:6379. Empty = shops bring their own Redis.
   */
  sharedRedisUrl: () => optionalEnv('SHARED_REDIS_URL')?.replace(/\/\d*$/, ''),
  /** How many databases the shared Redis has (its `databases` setting); 0 is never used. */
  sharedRedisDatabases: () => Number(optionalEnv('SHARED_REDIS_DATABASES') ?? 16),
  /** Vercel function region nearest to this server (bom1 = Mumbai). */
  vercelRegion: () => optionalEnv('VERCEL_FUNCTION_REGION') ?? 'bom1',
};

export const vercelSettings = {
  token: () => optionalEnv('VERCEL_TOKEN'),
  teamId: () => optionalEnv('VERCEL_TEAM_ID'),
  /** Only for storefronts deployed from Git instead of an uploaded release. */
  repo: () => optionalEnv('STOREFRONT_GIT_REPO'),
  branch: () => optionalEnv('STOREFRONT_GIT_BRANCH') ?? 'main',
};
