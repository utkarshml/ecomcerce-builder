import { exec } from 'node:child_process';
import { createSign } from 'node:crypto';
import { promisify } from 'node:util';
import { gcp, optionalEnv } from '../settings';

/**
 * Google Cloud calls the builder makes, over the REST APIs (no SDK): Secret Manager
 * for each store's credentials, Cloud Run jobs for migrations and Cloud Run services
 * for the store backends.
 */

export class GoogleApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GoogleApiError';
  }
}

// --- Authentication ---------------------------------------------------------------------

let cachedToken: { value: string; expiresAt: number } | undefined;

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

const base64url = (input: string | Buffer) => Buffer.from(input).toString('base64url');

/** OAuth token for a service account: a signed JWT exchanged at Google's token endpoint. */
async function serviceAccountToken(
  key: ServiceAccountKey,
): Promise<{ value: string; expiresAt: number }> {
  const tokenUri = key.token_uri ?? 'https://oauth2.googleapis.com/token';
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(
    JSON.stringify({
      iss: key.client_email,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      aud: tokenUri,
      iat: now,
      exp: now + 3600,
    }),
  )}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(key.private_key);
  const response = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${base64url(signature)}`,
    }),
  });
  const body = (await response.json()) as {
    access_token?: string;
    expires_in?: number;
    error_description?: string;
  };
  if (!response.ok || !body.access_token) {
    throw new GoogleApiError(
      response.status,
      `Google rejected the service account key: ${body.error_description ?? response.statusText}`,
    );
  }
  return { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
}

async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;

  const rawKey = optionalEnv('GOOGLE_SERVICE_ACCOUNT_JSON');
  if (rawKey) {
    let key: ServiceAccountKey;
    try {
      key = JSON.parse(rawKey) as ServiceAccountKey;
    } catch {
      throw new Error(
        'GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON. Paste the whole key file on one line.',
      );
    }
    cachedToken = await serviceAccountToken(key);
    return cachedToken.value;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not set. See apps/builder/.env.example.');
  }
  // Development only: borrow the developer's own gcloud login.
  try {
    const { stdout } = await promisify(exec)('gcloud auth print-access-token');
    cachedToken = { value: stdout.trim(), expiresAt: Date.now() + 30 * 60 * 1000 };
    return cachedToken.value;
  } catch {
    throw new Error(
      'No Google credentials: set GOOGLE_SERVICE_ACCOUNT_JSON, or run `gcloud auth login` on this machine.',
    );
  }
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${await accessToken()}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { error: { message: text.slice(0, 300) } };
  }
  if (!response.ok) {
    const message =
      (parsed as { error?: { message?: string } }).error?.message ?? response.statusText;
    throw new GoogleApiError(response.status, message);
  }
  return parsed as T;
}

/** Runs a GET that may legitimately find nothing. */
async function getOrNull<T>(url: string): Promise<T | null> {
  try {
    return await call<T>('GET', url);
  } catch (error) {
    if (error instanceof GoogleApiError && error.status === 404) return null;
    throw error;
  }
}

// --- Secret Manager ---------------------------------------------------------------------

const secretsBase = () => `https://secretmanager.googleapis.com/v1/projects/${gcp.project()}`;

/**
 * Saves `value` as the newest version of secret `name`, creating the secret first if
 * needed. With `keepExisting`, a secret that already has a value is left alone, so
 * generated secrets (JWT, cookie) are not rotated when a step runs again.
 */
export async function putSecret(
  name: string,
  value: string,
  options: { keepExisting?: boolean; labels?: Record<string, string> } = {},
): Promise<void> {
  try {
    await call('POST', `${secretsBase()}/secrets?secretId=${encodeURIComponent(name)}`, {
      replication: { automatic: {} },
      labels: { 'managed-by': 'framework-builder', ...options.labels },
    });
  } catch (error) {
    if (!(error instanceof GoogleApiError) || error.status !== 409) throw error;
    if (
      options.keepExisting &&
      (await getOrNull(`${secretsBase()}/secrets/${name}/versions/latest`))
    )
      return;
  }
  await call('POST', `${secretsBase()}/secrets/${name}:addVersion`, {
    payload: { data: Buffer.from(value, 'utf8').toString('base64') },
  });
}

// --- Cloud Run --------------------------------------------------------------------------

const runBase = (region: string) =>
  `https://run.googleapis.com/v2/projects/${gcp.project()}/locations/${region}`;

export type EnvVar =
  | { name: string; value: string }
  | { name: string; valueSource: { secretKeyRef: { secret: string; version: string } } };

export const plainEnv = (name: string, value: string): EnvVar => ({ name, value });
export const secretEnv = (name: string, secret: string): EnvVar => ({
  name,
  valueSource: { secretKeyRef: { secret, version: 'latest' } },
});

interface Container {
  image: string;
  args?: string[];
  env?: EnvVar[];
  resources?: { limits?: Record<string, string>; startupCpuBoost?: boolean; cpuIdle?: boolean };
  [key: string]: unknown;
}

/** Service-level scaling. MANUAL with zero instances is how Cloud Run pauses a service. */
export interface ServiceScaling {
  scalingMode?: 'AUTOMATIC' | 'MANUAL';
  manualInstanceCount?: number;
  minInstanceCount?: number;
  maxInstanceCount?: number;
}

export interface RunService {
  name: string;
  uri?: string;
  urls?: string[];
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  ingress?: string;
  launchStage?: string;
  scaling?: ServiceScaling;
  traffic?: unknown;
  /** True while Cloud Run is still applying the last change. */
  reconciling?: boolean;
  terminalCondition?: { state?: string; message?: string };
  latestReadyRevision?: string;
  updateTime?: string;
  template: { containers: Container[]; revision?: string; [key: string]: unknown };
}

export interface RunJob {
  name: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  launchStage?: string;
  template: {
    template: { containers: Container[]; [key: string]: unknown };
    [key: string]: unknown;
  };
}

export interface RunExecution {
  name: string;
  taskCount?: number;
  succeededCount?: number;
  failedCount?: number;
  cancelledCount?: number;
  completionTime?: string;
  logUri?: string;
}

export interface Operation {
  name: string;
  done?: boolean;
  error?: { code?: number; message?: string };
  metadata?: { name?: string };
  response?: { name?: string };
}

export const getService = (region: string, id: string) =>
  getOrNull<RunService>(`${runBase(region)}/services/${id}`);

export const getJob = (region: string, id: string) =>
  getOrNull<RunJob>(`${runBase(region)}/jobs/${id}`);

export const getOperation = (name: string) =>
  call<Operation>('GET', `https://run.googleapis.com/v2/${name}`);

export const getExecution = (name: string) =>
  call<RunExecution>('GET', `https://run.googleapis.com/v2/${name}`);

/**
 * Waits for a short operation to finish, up to `timeoutMs`. Returns the operation as
 * last seen; `done` is false when it is still running, and the caller decides what to
 * tell the user. Only for changes that normally land within a request's lifetime.
 */
export async function waitForOperation(name: string, timeoutMs: number): Promise<Operation> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const operation = await getOperation(name);
    if (operation.done || Date.now() >= deadline) return operation;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

/** The image new store backends run: BACKEND_IMAGE, or the one the reference service runs now. */
export async function backendImage(): Promise<string> {
  const pinned = gcp.image();
  if (pinned) return pinned;
  const reference = await getService(gcp.defaultRegion(), gcp.referenceService());
  const image = reference?.template.containers[0]?.image;
  if (!image) {
    throw new Error(
      `Cannot tell which backend image to use: Cloud Run service "${gcp.referenceService()}" was not found in ${gcp.defaultRegion()}. Set BACKEND_IMAGE.`,
    );
  }
  return image;
}

const RESOURCES = { limits: { cpu: '1', memory: '2Gi' } };

export function createJob(
  region: string,
  id: string,
  input: { image: string; args: string[]; env: EnvVar[]; labels: Record<string, string> },
) {
  return call<Operation>('POST', `${runBase(region)}/jobs?jobId=${id}`, {
    labels: input.labels,
    template: {
      taskCount: 1,
      template: {
        containers: [
          { image: input.image, args: input.args, env: input.env, resources: RESOURCES },
        ],
        maxRetries: 0,
        timeout: '900s',
      },
    },
  });
}

/**
 * Starts one execution of a job, optionally with different arguments (e.g. `user -e … -p …`)
 * and a longer time limit than the job's own.
 */
export function runJob(region: string, id: string, args?: string[], timeout?: string) {
  return call<Operation>('POST', `${runBase(region)}/jobs/${id}:run`, {
    ...(args || timeout
      ? {
          overrides: {
            ...(args ? { containerOverrides: [{ args }] } : {}),
            ...(timeout ? { timeout } : {}),
          },
        }
      : {}),
  });
}

export function createService(
  region: string,
  id: string,
  input: { image: string; env: EnvVar[]; labels: Record<string, string> },
) {
  return call<Operation>('POST', `${runBase(region)}/services?serviceId=${id}`, {
    labels: input.labels,
    ingress: 'INGRESS_TRAFFIC_ALL',
    template: {
      // One instance: Medusa then needs no Redis for sessions, locks and workflows.
      scaling: { minInstanceCount: 0, maxInstanceCount: 1 },
      timeout: '300s',
      containers: [
        {
          image: input.image,
          env: input.env,
          // CPU stays allocated between requests, so subscribers and workflows keep running.
          resources: { ...RESOURCES, cpuIdle: false, startupCpuBoost: true },
        },
      ],
    },
  });
}

/**
 * Updates a service. The API replaces the whole resource, so everything the builder
 * does not change is sent back as it was read.
 */
function patchService(
  service: RunService,
  changes: {
    env?: Record<string, string>;
    scaling?: ServiceScaling;
    /** Replaces the container's whole environment (instead of merging `env` into it). */
    replaceEnv?: EnvVar[];
    image?: string;
  },
) {
  const [current, ...others] = service.template.containers;
  const container = changes.image ? { ...current, image: changes.image } : current;
  const replaced = changes.env ?? {};
  const kept = (changes.replaceEnv ?? container.env ?? []).filter(
    (entry) => !(entry.name in replaced),
  );
  const env = [...kept, ...Object.entries(replaced).map(([name, value]) => plainEnv(name, value))];
  // A revision name can be used once; drop it so Cloud Run generates the next one.
  const { revision: _revision, ...template } = service.template;
  return call<Operation>('PATCH', `https://run.googleapis.com/v2/${service.name}`, {
    labels: service.labels,
    annotations: service.annotations,
    ingress: service.ingress,
    launchStage: service.launchStage,
    scaling: changes.scaling ?? service.scaling,
    traffic: service.traffic,
    template: { ...template, containers: [{ ...container, env }, ...others] },
  });
}

/** Replaces environment variables on a running service; Cloud Run rolls out a new revision. */
export const updateServiceEnv = (service: RunService, changes: Record<string, string>) =>
  patchService(service, { env: changes });

/** Puts the service on another image and/or a complete new environment; rolls out a new revision. */
export const updateServiceContainer = (
  service: RunService,
  changes: { image?: string; env?: EnvVar[] },
) => patchService(service, { image: changes.image, replaceEnv: changes.env });

/** Points the setup job at another image and/or environment, for the next migration run. */
export function updateJob(job: RunJob, changes: { image?: string; env?: EnvVar[] }) {
  const [current, ...others] = job.template.template.containers;
  const container = {
    ...current,
    ...(changes.image ? { image: changes.image } : {}),
    ...(changes.env ? { env: changes.env } : {}),
  };
  return call<Operation>('PATCH', `https://run.googleapis.com/v2/${job.name}`, {
    labels: job.labels,
    annotations: job.annotations,
    launchStage: job.launchStage,
    template: {
      ...job.template,
      template: { ...job.template.template, containers: [container, ...others] },
    },
  });
}

/** Stops the service: no instance runs and every request is answered with 503. Nothing is deleted. */
export const pauseService = (service: RunService) =>
  patchService(service, { scaling: { scalingMode: 'MANUAL', manualInstanceCount: 0 } });

/** Puts a paused service back on automatic scaling (it starts again on the next request). */
export const resumeService = (service: RunService) =>
  patchService(service, { scaling: { scalingMode: 'AUTOMATIC' } });

export const isPaused = (service: RunService) =>
  service.scaling?.scalingMode === 'MANUAL' && (service.scaling.manualInstanceCount ?? 0) === 0;

/** Rolls out a fresh revision, so the backend restarts and reads its secrets again. */
export const restartService = (service: RunService) =>
  patchService(service, { env: { RESTARTED_AT: new Date().toISOString() } });

/** Deletes a resource that may already be gone; true when a deletion was started. */
async function deleteIfPresent(url: string): Promise<boolean> {
  try {
    await call('DELETE', url);
    return true;
  } catch (error) {
    if (error instanceof GoogleApiError && error.status === 404) return false;
    throw error;
  }
}

export const deleteService = (region: string, id: string) =>
  deleteIfPresent(`${runBase(region)}/services/${id}`);

export const deleteJob = (region: string, id: string) =>
  deleteIfPresent(`${runBase(region)}/jobs/${id}`);

export const deleteSecret = (name: string) => deleteIfPresent(`${secretsBase()}/secrets/${name}`);

/** Ids of the secrets carrying a label, e.g. every secret of one store. */
export async function listSecretIds(label: string, value: string): Promise<string[]> {
  const ids: string[] = [];
  let pageToken = '';
  do {
    const query = new URLSearchParams({ filter: `labels.${label}=${value}`, pageSize: '100' });
    if (pageToken) query.set('pageToken', pageToken);
    const page = await call<{ secrets?: Array<{ name: string }>; nextPageToken?: string }>(
      'GET',
      `${secretsBase()}/secrets?${query}`,
    );
    for (const secret of page.secrets ?? []) ids.push(secret.name.split('/').pop() ?? secret.name);
    pageToken = page.nextPageToken ?? '';
  } while (pageToken);
  return ids;
}

// --- Cloud Storage ----------------------------------------------------------------------

const storageBase = 'https://storage.googleapis.com';

async function storageError(response: Response): Promise<GoogleApiError> {
  const text = await response.text();
  let message = text.slice(0, 300) || response.statusText;
  try {
    message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
  } catch {
    // not JSON
  }
  return new GoogleApiError(response.status, message);
}

/**
 * Opens a resumable upload and returns its session URL. The browser then sends the
 * file straight to Cloud Storage (no size limit from the builder); the session URL is
 * the only credential it needs. Passing the page's origin makes Cloud Storage answer
 * the browser's requests with matching CORS headers.
 */
export async function startResumableUpload(
  bucket: string,
  object: string,
  input: { size: number; contentType: string; origin: string },
): Promise<string> {
  const response = await fetch(
    `${storageBase}/upload/storage/v1/b/${bucket}/o?uploadType=resumable&name=${encodeURIComponent(object)}`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        'content-type': 'application/json',
        'x-upload-content-type': input.contentType,
        'x-upload-content-length': String(input.size),
        origin: input.origin,
      },
      body: JSON.stringify({ name: object, contentType: input.contentType }),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) throw await storageError(response);
  const location = response.headers.get('location');
  if (!location) throw new Error('Cloud Storage did not return an upload address.');
  return location;
}

export async function getObjectInfo(
  bucket: string,
  object: string,
): Promise<{ size: number } | null> {
  const info = await getOrNull<{ size?: string }>(
    `${storageBase}/storage/v1/b/${bucket}/o/${encodeURIComponent(object)}`,
  );
  return info ? { size: Number(info.size ?? 0) } : null;
}

export async function downloadObject(bucket: string, object: string): Promise<Buffer> {
  const response = await fetch(
    `${storageBase}/storage/v1/b/${bucket}/o/${encodeURIComponent(object)}?alt=media`,
    {
      headers: { authorization: `Bearer ${await accessToken()}` },
      signal: AbortSignal.timeout(120_000),
    },
  );
  if (!response.ok) throw await storageError(response);
  return Buffer.from(await response.arrayBuffer());
}

/** Stores a small object in one request (the builder's cleaned copy of an upload). */
export async function uploadObject(
  bucket: string,
  object: string,
  data: Buffer,
  contentType: string,
): Promise<void> {
  const response = await fetch(
    `${storageBase}/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(object)}`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': contentType },
      body: new Uint8Array(data),
      signal: AbortSignal.timeout(120_000),
    },
  );
  if (!response.ok) throw await storageError(response);
}

export const deleteObject = (bucket: string, object: string) =>
  deleteIfPresent(`${storageBase}/storage/v1/b/${bucket}/o/${encodeURIComponent(object)}`);

// --- Cloud Build ------------------------------------------------------------------------

export interface CloudBuild {
  id: string;
  status?:
    | 'STATUS_UNKNOWN'
    | 'PENDING'
    | 'QUEUED'
    | 'WORKING'
    | 'SUCCESS'
    | 'FAILURE'
    | 'INTERNAL_ERROR'
    | 'TIMEOUT'
    | 'CANCELLED'
    | 'EXPIRED';
  statusDetail?: string;
  logUrl?: string;
  failureInfo?: { detail?: string };
  results?: { images?: Array<{ name?: string; digest?: string }> };
  startTime?: string;
  finishTime?: string;
}

const buildsBase = () => `https://cloudbuild.googleapis.com/v1/projects/${gcp.project()}/builds`;

/** Builds a container image from a source archive in Cloud Storage. Returns the build id. */
export async function startImageBuild(input: {
  bucket: string;
  object: string;
  dockerfile: string;
  image: string;
}): Promise<string> {
  const operation = await call<{ metadata?: { build?: { id?: string } } }>('POST', buildsBase(), {
    source: { storageSource: { bucket: input.bucket, object: input.object } },
    steps: [
      {
        name: 'gcr.io/cloud-builders/docker',
        args: ['build', '-f', input.dockerfile, '-t', input.image, '.'],
      },
    ],
    images: [input.image],
    timeout: '1800s',
    tags: ['framework-builder'],
    options: { machineType: 'E2_HIGHCPU_8', logging: 'CLOUD_LOGGING_ONLY' },
  });
  const id = operation.metadata?.build?.id;
  if (!id) throw new Error('Cloud Build accepted the build but returned no build id.');
  return id;
}

export const getBuild = (id: string) => call<CloudBuild>('GET', `${buildsBase()}/${id}`);

/** Store backends serve the public storefront API, so anyone may call them. */
export function allowPublicAccess(region: string, id: string) {
  return call('POST', `${runBase(region)}/services/${id}:setIamPolicy`, {
    policy: { bindings: [{ role: 'roles/run.invoker', members: ['allUsers'] }] },
  });
}

export const consoleJobUrl = (region: string, id: string) =>
  `https://console.cloud.google.com/run/jobs/details/${region}/${id}/executions?project=${gcp.project()}`;

export const consoleServiceUrl = (region: string, id: string) =>
  `https://console.cloud.google.com/run/detail/${region}/${id}/logs?project=${gcp.project()}`;
