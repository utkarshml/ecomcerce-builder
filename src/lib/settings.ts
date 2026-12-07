/**
 * Builder configuration, read from the environment (see apps/builder/.env.example).
 * Values are read when used, so a missing one fails the action that needs it with
 * the variable's name instead of failing the whole app at start.
 */

export function optionalEnv(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

export function requireEnv(name: string): string {
  const value = optionalEnv(name);
  if (!value) {
    throw new Error(`${name} is not set. See apps/builder/.env.example.`);
  }
  return value;
}

export const gcp = {
  project: () => requireEnv('GCP_PROJECT_ID'),
  defaultRegion: () => optionalEnv('GCP_REGION') ?? 'asia-south1',
  /** The Cloud Run service whose image new store backends copy when BACKEND_IMAGE is empty. */
  referenceService: () => optionalEnv('BACKEND_REFERENCE_SERVICE') ?? 'backend',
  image: () => optionalEnv('BACKEND_IMAGE'),
  /** Bucket for uploaded release archives. The project's Cloud Build bucket exists already. */
  releasesBucket: () =>
    optionalEnv('BUILDER_RELEASES_BUCKET') ?? `${requireEnv('GCP_PROJECT_ID')}_cloudbuild`,
  /** Where backend releases are pushed as container images (an Artifact Registry repository). */
  imageRepository: () =>
    optionalEnv('BACKEND_IMAGE_REPOSITORY') ??
    `${optionalEnv('GCP_REGION') ?? 'asia-south1'}-docker.pkg.dev/${requireEnv('GCP_PROJECT_ID')}/framework/backend`,
};

export const vercelSettings = {
  token: () => optionalEnv('VERCEL_TOKEN'),
  teamId: () => optionalEnv('VERCEL_TEAM_ID'),
  /** Only for storefronts deployed from Git instead of an uploaded release. */
  repo: () => optionalEnv('STOREFRONT_GIT_REPO'),
  branch: () => optionalEnv('STOREFRONT_GIT_BRANCH') ?? 'main',
};
