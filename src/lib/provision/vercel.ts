import { vercelSettings } from '../settings';

/**
 * Vercel REST API calls: one Vercel project per store, deployed from an uploaded
 * storefront release (as files) or from the Git repository, plus custom domains.
 */

export class VercelApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string | undefined,
    message: string,
    /** The `error` object of the response, for codes that carry details. */
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'VercelApiError';
  }
}

export function vercelConfigured(): boolean {
  return Boolean(vercelSettings.token());
}

/** Deploying from the Git branch needs the repository on top of the token. */
export function gitDeploysConfigured(): boolean {
  return Boolean(vercelSettings.token() && vercelSettings.repo());
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = vercelSettings.token();
  if (!token) throw new Error('VERCEL_TOKEN is not set. See .env.example.');

  const url = new URL(`https://api.vercel.com${path}`);
  const teamId = vercelSettings.teamId();
  if (teamId) url.searchParams.set('teamId', teamId);

  const response = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let parsed: unknown = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { error: { message: text.slice(0, 300) } };
  }
  if (!response.ok) {
    const error = (
      parsed as { error?: { code?: string; message?: string } & Record<string, unknown> }
    ).error;
    throw new VercelApiError(
      response.status,
      error?.code,
      error?.message ?? response.statusText,
      error ?? {},
    );
  }
  return parsed as T;
}

async function getOrNull<T>(path: string): Promise<T | null> {
  try {
    return await call<T>('GET', path);
  } catch (error) {
    if (error instanceof VercelApiError && error.status === 404) return null;
    throw error;
  }
}

export interface VercelProject {
  id: string;
  name: string;
  link?: { type?: string; repoId?: number | string; org?: string; repo?: string };
}

export interface VercelDeployment {
  id: string;
  url?: string;
  readyState?: 'QUEUED' | 'INITIALIZING' | 'BUILDING' | 'READY' | 'ERROR' | 'CANCELED' | 'BLOCKED';
  alias?: string[];
  errorMessage?: string;
  inspectorUrl?: string;
}

export interface EnvValue {
  key: string;
  value: string;
}

const ENV_TARGETS = ['production', 'preview', 'development'];

/** Finds the store's Vercel project or creates it, linked to the repository and the theme's app directory. */
export async function ensureProject(input: {
  name: string;
  rootDirectory: string | null;
  /** Vercel region for the storefront's server code, e.g. `bom1`. */
  functionRegion: string;
}): Promise<VercelProject> {
  const existing = await getOrNull<VercelProject>(`/v9/projects/${encodeURIComponent(input.name)}`);
  if (existing) {
    // Brought back in line every deploy: projects made before regions were set, changed by
    // hand, or moved between an all-themes release (root = the theme's app folder) and a
    // standalone frontend (root = the upload itself, null). A deployment's own
    // projectSettings.rootDirectory of null does not clear the project's saved value.
    await call('PATCH', `/v9/projects/${existing.id}`, {
      serverlessFunctionRegion: input.functionRegion,
      rootDirectory: input.rootDirectory,
    });
    return existing;
  }
  return call<VercelProject>('POST', '/v11/projects', {
    name: input.name,
    framework: 'nextjs',
    rootDirectory: input.rootDirectory,
    // Only for Git deploys; a project fed with uploaded releases has no repository.
    ...(vercelSettings.repo() ? { gitRepository: { type: 'github', repo: vercelSettings.repo() } } : {}),
    // Vercel refuses this together with resourceConfig.functionDefaultRegions; one is enough.
    serverlessFunctionRegion: input.functionRegion,
  });
}

/** Removes the store's Vercel project with all its deployments and domains. A missing project is fine. */
export async function deleteProject(projectId: string): Promise<void> {
  try {
    await call('DELETE', `/v9/projects/${projectId}`);
  } catch (error) {
    if (!(error instanceof VercelApiError) || error.status !== 404) throw error;
  }
}

/** Sets build-time variables, replacing any earlier value of the same key. */
export async function setProjectEnv(projectId: string, values: EnvValue[]): Promise<void> {
  await call(
    'POST',
    `/v10/projects/${projectId}/env?upsert=true`,
    values.map((entry) => ({ ...entry, type: 'encrypted', target: ENV_TARGETS })),
  );
}

/** Builds and publishes the project from the configured branch. */
export function createDeployment(project: VercelProject): Promise<VercelDeployment> {
  const [org, repo] = (vercelSettings.repo() ?? '').split('/');
  const ref = vercelSettings.branch();
  const gitSource = project.link?.repoId
    ? { type: 'github', repoId: project.link.repoId, ref }
    : { type: 'github', org, repo, ref };
  return call<VercelDeployment>('POST', '/v13/deployments', {
    name: project.name,
    project: project.id,
    target: 'production',
    gitSource,
  });
}

export const getDeployment = (id: string) =>
  call<VercelDeployment>('GET', `/v13/deployments/${id}`);

export interface ProjectDomain {
  name: string;
  verified: boolean;
  verification?: Array<{ type: string; domain: string; value: string; reason?: string }>;
}

export async function addDomain(projectId: string, domain: string): Promise<ProjectDomain> {
  try {
    return await call<ProjectDomain>('POST', `/v10/projects/${projectId}/domains`, {
      name: domain,
    });
  } catch (error) {
    // Adding the same domain twice is fine: report its current state.
    if (error instanceof VercelApiError && error.status === 409) {
      const current = await getOrNull<ProjectDomain>(`/v9/projects/${projectId}/domains/${domain}`);
      if (current) return current;
    }
    throw error;
  }
}

export const getProjectDomain = (projectId: string, domain: string) =>
  getOrNull<ProjectDomain>(`/v9/projects/${projectId}/domains/${domain}`);

export const verifyDomain = (projectId: string, domain: string) =>
  call<ProjectDomain>('POST', `/v9/projects/${projectId}/domains/${domain}/verify`);

export interface DomainConfig {
  misconfigured: boolean;
  recommendedCNAME?: Array<{ rank: number; value: string }>;
  recommendedIPv4?: Array<{ rank: number; value: string[] }>;
}

export const getDomainConfig = (domain: string) =>
  call<DomainConfig>('GET', `/v6/domains/${domain}/config`);

// --- Deploying uploaded files ------------------------------------------------------------

export interface DeploymentFile {
  /** Path from the repository root. */
  path: string;
  data: Buffer;
  sha: string;
}

/**
 * Creates a production deployment from files instead of Git. Vercel only needs the
 * files it has not stored yet: when some are missing it answers with their SHA-1s,
 * the caller uploads those and asks again. Paths are relative to the repository root
 * and `rootDirectory` points Vercel at the theme's app, as with a Git deployment.
 */
export interface FileDeploymentSettings {
  /** The app's folder inside the upload; null when the upload is the app itself. */
  rootDirectory: string | null;
}

export async function createFileDeployment(
  project: VercelProject,
  files: DeploymentFile[],
  settings: FileDeploymentSettings,
): Promise<{ deployment: VercelDeployment } | { missing: string[] }> {
  try {
    const deployment = await call<VercelDeployment>(
      'POST',
      '/v13/deployments?skipAutoDetectionConfirmation=1',
      {
        name: project.name,
        project: project.id,
        target: 'production',
        files: files.map((file) => ({ file: file.path, sha: file.sha, size: file.data.length })),
        projectSettings: {
          framework: 'nextjs',
          rootDirectory: settings.rootDirectory,
          // Without this, an upload is built from a copy of the root directory alone, where
          // pnpm cannot see the workspace. With it, Vercel builds inside the whole repository
          // and detects pnpm and Turbo as it does for Git deployments.
          sourceFilesOutsideRootDirectory: true,
          installCommand: null,
          buildCommand: null,
        },
      },
    );
    return { deployment };
  } catch (error) {
    const missing = error instanceof VercelApiError ? error.details.missing : undefined;
    if (
      error instanceof VercelApiError &&
      error.code === 'missing_files' &&
      Array.isArray(missing)
    ) {
      return { missing: missing as string[] };
    }
    throw error;
  }
}

/** Stores one file with Vercel, addressed by its SHA-1. */
export async function uploadFile(file: DeploymentFile): Promise<void> {
  const token = vercelSettings.token();
  if (!token) throw new Error('VERCEL_TOKEN is not set. See .env.example.');
  const url = new URL('https://api.vercel.com/v2/files');
  const teamId = vercelSettings.teamId();
  if (teamId) url.searchParams.set('teamId', teamId);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/octet-stream',
      'content-length': String(file.data.length),
      'x-vercel-digest': file.sha,
    },
    body: new Uint8Array(file.data),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new VercelApiError(
      response.status,
      undefined,
      `Uploading ${file.path} failed: ${text.slice(0, 200)}`,
    );
  }
}

/** Uploads files until all are sent or `budgetMs` runs out; returns how many are left. */
export async function uploadFiles(
  files: DeploymentFile[],
  budgetMs: number,
  concurrency = 8,
): Promise<number> {
  const deadline = Date.now() + budgetMs;
  const queue = [...files];
  const worker = async () => {
    while (queue.length > 0 && Date.now() < deadline) {
      const file = queue.shift()!;
      try {
        await uploadFile(file);
      } catch (error) {
        queue.push(file);
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return queue.length;
}

// --- Project environment variables -------------------------------------------------------

export async function listProjectEnv(
  projectId: string,
): Promise<Array<{ id: string; key: string }>> {
  const result = await call<{ envs?: Array<{ id: string; key: string }> }>(
    'GET',
    `/v10/projects/${projectId}/env`,
  );
  return result.envs ?? [];
}

/** Removes variables by name (all targets). Names that are not set are ignored. */
export async function deleteProjectEnv(projectId: string, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const wanted = new Set(keys);
  for (const env of await listProjectEnv(projectId)) {
    if (wanted.has(env.key)) await call('DELETE', `/v9/projects/${projectId}/env/${env.id}`);
  }
}
