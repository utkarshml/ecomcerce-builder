import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { decrypt, encrypt } from '../crypto';
import { server } from '../settings';

/**
 * Where store backends run: Docker containers on the server the builder runs on.
 *
 * This keeps the shape of the Google Cloud calls the setup steps were written against
 * (services, jobs, executions, operations, secrets, objects, builds), so the steps,
 * the backend controls and teardown work unchanged:
 *
 * - A *service* is a long-running container (`store-<slug>-r<revision>`) behind the
 *   Traefik proxy, which sends the store's public hostname to it. A change starts a new
 *   container, waits for it to answer /health, then removes the old one.
 * - A *job* is a saved container definition; each *execution* is a one-off container
 *   (migrations, creating the admin user, loading the catalog).
 * - *Secrets* are files in the data directory, encrypted with BUILDER_SECRET.
 * - *Objects* (uploaded releases) are files in the data directory.
 * - *Builds* run `docker build` on this server.
 *
 * Slow work (image pulls, container starts, builds) runs in the builder process and is
 * followed through an operation, as on Google Cloud.
 */

export class RuntimeError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'RuntimeError';
  }
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// --- Docker Engine API ------------------------------------------------------------------

function dockerRequest(
  method: string,
  apiPath: string,
  options: { json?: unknown; timeoutMs?: number } = {},
): Promise<{ status: number; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const payload =
      options.json === undefined ? undefined : Buffer.from(JSON.stringify(options.json));
    const request = http.request(
      {
        socketPath: server.dockerSocket(),
        method,
        path: apiPath,
        headers: payload
          ? { 'content-type': 'application/json', 'content-length': payload.length }
          : {},
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks) }),
        );
        response.on('error', reject);
      },
    );
    request.setTimeout(options.timeoutMs ?? 60_000, () =>
      request.destroy(new Error(`Docker did not answer ${method} ${apiPath} in time.`)),
    );
    request.on('error', (error: NodeJS.ErrnoException) =>
      reject(
        error.code === 'ENOENT' || error.code === 'EACCES' || error.code === 'ECONNREFUSED'
          ? new Error(
              `The builder cannot reach Docker at ${server.dockerSocket()} (${error.code}). Mount the Docker socket into the builder.`,
            )
          : error,
      ),
    );
    request.end(payload);
  });
}

async function docker<T>(
  method: string,
  apiPath: string,
  json?: unknown,
  timeoutMs?: number,
): Promise<T> {
  const response = await dockerRequest(method, apiPath, { json, timeoutMs });
  const text = response.body.toString('utf8');
  if (response.status >= 400) {
    let message = text.trim() || `HTTP ${response.status}`;
    try {
      message = (JSON.parse(text) as { message?: string }).message ?? message;
    } catch {
      // not JSON
    }
    throw new RuntimeError(response.status, message);
  }
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as T;
  }
}

/** Runs a Docker call that may legitimately find nothing. */
async function dockerOrNull<T>(method: string, apiPath: string): Promise<T | null> {
  try {
    return await docker<T>(method, apiPath);
  } catch (error) {
    if (error instanceof RuntimeError && error.status === 404) return null;
    throw error;
  }
}

interface ContainerSummary {
  Id: string;
  Names: string[];
  Image: string;
  Created: number;
  State: string;
  Status: string;
  Labels: Record<string, string>;
}

interface ContainerInspect {
  Id: string;
  Name: string;
  Created: string;
  RestartCount: number;
  Config: { Image: string; Labels: Record<string, string> };
  State: {
    Status: string;
    Running: boolean;
    Restarting: boolean;
    ExitCode: number;
    Error?: string;
    StartedAt: string;
    FinishedAt: string;
  };
  NetworkSettings: { Networks: Record<string, { IPAddress?: string }> };
}

const listContainers = (label: string) =>
  docker<ContainerSummary[]>(
    'GET',
    `/containers/json?all=1&filters=${encodeURIComponent(JSON.stringify({ label: [label] }))}`,
  ).then((list) => list.sort((a, b) => b.Created - a.Created || b.Id.localeCompare(a.Id)));

const inspectContainer = (id: string) =>
  dockerOrNull<ContainerInspect>('GET', `/containers/${encodeURIComponent(id)}/json`);

async function removeContainer(id: string): Promise<void> {
  try {
    await docker('DELETE', `/containers/${encodeURIComponent(id)}?force=1&v=1`);
  } catch (error) {
    if (!(error instanceof RuntimeError) || ![404, 409].includes(error.status)) throw error;
  }
}

async function stopContainer(id: string): Promise<void> {
  try {
    await docker('POST', `/containers/${encodeURIComponent(id)}/stop?t=10`, undefined, 60_000);
  } catch (error) {
    // 304: already stopped.
    if (!(error instanceof RuntimeError) || ![304, 404].includes(error.status)) throw error;
  }
}

/** The last lines a container wrote. Docker frames stdout/stderr unless it has a TTY. */
async function containerLogs(id: string, lines: number): Promise<string> {
  const response = await dockerRequest(
    'GET',
    `/containers/${encodeURIComponent(id)}/logs?stdout=1&stderr=1&tail=${lines}`,
  );
  if (response.status >= 400) return '';
  const body = response.body;
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= body.length && body[offset] <= 2 && body.readUInt16BE(offset + 1) === 0) {
    const size = body.readUInt32BE(offset + 4);
    parts.push(body.subarray(offset + 8, offset + 8 + size));
    offset += 8 + size;
  }
  return (offset === 0 ? body : Buffer.concat(parts)).toString('utf8');
}

const tailLines = (text: string, count: number) =>
  text.trimEnd().split('\n').slice(-count).join('\n');

let networkReady: Promise<void> | undefined;

/** The network every container of the setup shares, created on first use. */
function ensureNetwork(): Promise<void> {
  networkReady ??= (async () => {
    const name = server.network();
    if (await dockerOrNull('GET', `/networks/${encodeURIComponent(name)}`)) return;
    await docker('POST', '/networks/create', {
      Name: name,
      Driver: 'bridge',
      Labels: { 'managed-by': 'framework-builder' },
    }).catch((error) => {
      if (!(error instanceof RuntimeError && error.status === 409)) throw error;
    });
  })().catch((error) => {
    networkReady = undefined;
    throw error;
  });
  return networkReady;
}

function splitReference(reference: string): { fromImage: string; tag?: string } {
  if (reference.includes('@')) return { fromImage: reference };
  const slash = reference.lastIndexOf('/');
  const colon = reference.lastIndexOf(':');
  return colon > slash
    ? { fromImage: reference.slice(0, colon), tag: reference.slice(colon + 1) }
    : { fromImage: reference, tag: 'latest' };
}

/** Makes sure an image is on this server, pulling it from its registry if needed. */
async function ensureImage(image: string): Promise<void> {
  if (await dockerOrNull('GET', `/images/${encodeURIComponent(image)}/json`)) return;
  // Release images are built here and exist nowhere else.
  if (image.startsWith('sha256:') || image.startsWith(`${server.imageRepository()}:`))
    throw new Error(`The image ${image} is no longer on this server. Upload the release again.`);
  const { fromImage, tag } = splitReference(image);
  const query = new URLSearchParams({ fromImage, ...(tag ? { tag } : {}) });
  const response = await dockerRequest('POST', `/images/create?${query}`, {
    timeoutMs: 15 * 60_000,
  });
  const text = response.body.toString('utf8');
  if (response.status >= 400) throw new Error(`Docker could not pull ${image}: ${text.trim()}`);
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as { error?: string };
      if (event.error) throw new Error(`Docker could not pull ${image}: ${event.error}`);
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
  }
}

// --- Files in the data directory --------------------------------------------------------

function dataPath(...parts: string[]): string {
  const root = path.resolve(server.dataDir());
  const target = path.resolve(root, ...parts);
  if (!target.startsWith(`${root}${path.sep}`)) throw new Error(`Invalid path: ${parts.join('/')}`);
  return target;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Writes through a temporary file, so a reader never sees half a file. */
async function writeFileAtomic(file: string, data: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(temporary, data, { mode: 0o600 });
  await fs.rename(temporary, file);
}

async function removeFile(file: string): Promise<boolean> {
  try {
    await fs.unlink(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

// --- Operations -------------------------------------------------------------------------

export interface Operation {
  name: string;
  done?: boolean;
  error?: { code?: number; message?: string };
  metadata?: { name?: string };
  response?: { name?: string };
}

interface OperationState {
  done: boolean;
  error?: { message: string };
  metadata?: { name?: string };
  createdAt: number;
}

// Kept across hot reloads in development, like the database pool.
const globalState = globalThis as unknown as {
  __runtimeOperations?: Map<string, OperationState>;
  __runtimeQueues?: Map<string, Promise<unknown>>;
  __runtimeRollouts?: Set<string>;
  __runtimeBuilds?: Set<string>;
};
const operations = (globalState.__runtimeOperations ??= new Map());
const queues = (globalState.__runtimeQueues ??= new Map());
const rollouts = (globalState.__runtimeRollouts ??= new Set());
const activeBuilds = (globalState.__runtimeBuilds ??= new Set());

/** Runs `work` after the previous work with the same key, so changes to one service never overlap. */
function serial<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);
  queues.set(key, next);
  void next.finally(() => {
    if (queues.get(key) === next) queues.delete(key);
  }).catch(() => undefined);
  return next;
}

/** Starts slow work in the background and returns the operation that follows it. */
function track(work: () => Promise<void>, metadata?: { name?: string }): Operation {
  const now = Date.now();
  for (const [key, state] of operations)
    if (state.done && now - state.createdAt > 3_600_000) operations.delete(key);
  const name = `operations/${randomUUID()}`;
  const state: OperationState = { done: false, metadata, createdAt: now };
  operations.set(name, state);
  work().then(
    () => {
      state.done = true;
    },
    (error) => {
      state.done = true;
      state.error = { message: errorText(error) };
      console.error('[builder] operation failed:', errorText(error));
    },
  );
  return { name, done: false, metadata };
}

function finished(metadata?: { name?: string }): Operation {
  const name = `operations/${randomUUID()}`;
  operations.set(name, { done: true, metadata, createdAt: Date.now() });
  return { name, done: true, metadata };
}

export async function getOperation(name: string): Promise<Operation> {
  const state = operations.get(name);
  if (!state) {
    return {
      name,
      done: true,
      error: { message: 'The builder restarted while this was in progress. Press Retry.' },
    };
  }
  return { name, done: state.done, error: state.error, metadata: state.metadata };
}

/**
 * Waits for an operation to finish, up to `timeoutMs`. Returns the operation as last
 * seen; `done` is false when it is still running.
 */
export async function waitForOperation(name: string, timeoutMs: number): Promise<Operation> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const operation = await getOperation(name);
    if (operation.done || Date.now() >= deadline) return operation;
    await sleep(1000);
  }
}

// --- Secrets ----------------------------------------------------------------------------

const SECRET_NAME = /^[a-z0-9][a-z0-9-]{0,254}$/;

interface SecretFile {
  value: string;
  labels: Record<string, string>;
  updatedAt: string;
}

function secretPath(name: string): string {
  if (!SECRET_NAME.test(name)) throw new Error(`Invalid secret name "${name}".`);
  return dataPath('secrets', `${name}.json`);
}

/**
 * Saves `value` as secret `name`. With `keepExisting`, a secret that already has a
 * value is left alone, so generated secrets (JWT, cookie) are not rotated when a step
 * runs again.
 */
export async function putSecret(
  name: string,
  value: string,
  options: { keepExisting?: boolean; labels?: Record<string, string> } = {},
): Promise<void> {
  const file = secretPath(name);
  if (options.keepExisting && (await readJson<SecretFile>(file))) return;
  const content: SecretFile = {
    value: encrypt(value),
    labels: { 'managed-by': 'framework-builder', ...options.labels },
    updatedAt: new Date().toISOString(),
  };
  await writeFileAtomic(file, JSON.stringify(content));
}

async function readSecret(name: string): Promise<string> {
  const content = await readJson<SecretFile>(secretPath(name));
  if (!content) {
    throw new Error(
      `The secret "${name}" is missing on this server. Run the "Store credentials" step again (press Retry), or save the variable again.`,
    );
  }
  return decrypt(content.value);
}

export const deleteSecret = async (name: string) => removeFile(secretPath(name));

/** Names of the secrets carrying a label, e.g. every secret of one store. */
export async function listSecretIds(label: string, value: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(dataPath('secrets'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const ids: string[] = [];
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    const content = await readJson<SecretFile>(dataPath('secrets', entry));
    if (content?.labels?.[label] === value) ids.push(entry.slice(0, -'.json'.length));
  }
  return ids;
}

// --- Environment ------------------------------------------------------------------------

export type EnvVar =
  | { name: string; value: string }
  | { name: string; valueSource: { secretKeyRef: { secret: string; version: string } } };

export const plainEnv = (name: string, value: string): EnvVar => ({ name, value });
export const secretEnv = (name: string, secret: string): EnvVar => ({
  name,
  valueSource: { secretKeyRef: { secret, version: 'latest' } },
});

/** The container's environment as Docker takes it, with secrets read at this moment. */
async function resolveEnv(env: EnvVar[]): Promise<string[]> {
  const resolved: string[] = [];
  for (const entry of env) {
    const value =
      'value' in entry ? entry.value : await readSecret(entry.valueSource.secretKeyRef.secret);
    resolved.push(`${entry.name}=${value}`);
  }
  return resolved;
}

function memoryBytes(value: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*([kmg]?)b?$/i.exec(value.trim());
  if (!match) return 2 * 1024 ** 3;
  const unit = { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[match[2].toLowerCase() as '' | 'k'];
  return Math.round(Number(match[1]) * unit);
}

function hostConfig(restart: boolean) {
  return {
    NetworkMode: server.network(),
    Memory: memoryBytes(server.backendMemory()),
    NanoCpus: Math.round(server.backendCpus() * 1e9),
    // A database or Redis on the server itself is reachable as host.docker.internal.
    ExtraHosts: ['host.docker.internal:host-gateway'],
    LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '3' } },
    ...(restart ? { RestartPolicy: { Name: 'unless-stopped' } } : {}),
  };
}

// --- Services (store backends) ----------------------------------------------------------

interface Container {
  image: string;
  args?: string[];
  env?: EnvVar[];
  [key: string]: unknown;
}

/** Service-level scaling. MANUAL with zero instances means paused (the container is stopped). */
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
  scaling?: ServiceScaling;
  /** True while a change is still being rolled out. */
  reconciling?: boolean;
  terminalCondition?: { state?: string; message?: string };
  latestReadyRevision?: string;
  updateTime?: string;
  template: { containers: Container[]; [key: string]: unknown };
}

const SERVICE_LABEL = 'framework.service';
const SPEC_LABEL = 'framework.spec';
/** How long a new backend container may take to answer /health before the change is given up. */
const START_TIMEOUT_MS = 6 * 60_000;

interface ServiceSpec {
  image: string;
  env: EnvVar[];
}

const failedLogPath = (id: string) => dataPath('logs', `${id}.failed.log`);

const storeLabelsOf = (labels: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(labels).filter(([key]) => key === 'managed-by' || key === 'store'),
  );

export async function getService(_region: string, id: string): Promise<RunService | null> {
  const containers = await listContainers(`${SERVICE_LABEL}=${id}`);
  if (containers.length === 0) return null;
  const current = containers[0];
  const spec = JSON.parse(current.Labels[SPEC_LABEL] ?? '{}') as Partial<ServiceSpec>;
  const url = server.backendUrl(current.Labels.store);
  const paused = containers.every((item) => item.State === 'exited' || item.State === 'created');

  let terminalCondition: RunService['terminalCondition'] = { state: 'CONDITION_SUCCEEDED' };
  if (current.State === 'restarting' || current.State === 'dead') {
    const logs = tailLines(await containerLogs(current.Id, 15), 8);
    terminalCondition = {
      state: 'CONDITION_FAILED',
      message: `The backend container keeps stopping (${current.Status}).${logs ? ` Last output:\n${logs}` : ''}`,
    };
  }

  return {
    name: id,
    uri: url,
    urls: [url],
    labels: storeLabelsOf(current.Labels),
    scaling: paused ? { scalingMode: 'MANUAL', manualInstanceCount: 0 } : { scalingMode: 'AUTOMATIC' },
    reconciling: rollouts.has(id) || containers.length > 1,
    terminalCondition,
    latestReadyRevision: current.Names[0]?.replace(/^\//, ''),
    updateTime: current.Labels['framework.updated'],
    template: { containers: [{ image: spec.image ?? current.Image, env: spec.env ?? [] }] },
  };
}

/** Waits until a freshly started backend answers /health, or fails with what it printed. */
async function waitUntilHealthy(containerId: string): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    const container = await inspectContainer(containerId);
    if (!container) throw new Error('The new backend container disappeared while starting.');
    const { State } = container;
    if (State.Restarting || container.RestartCount > 0 || ['exited', 'dead'].includes(State.Status))
      throw new Error(`The backend stopped while starting (exit code ${State.ExitCode}).`);
    const address = container.NetworkSettings.Networks[server.network()]?.IPAddress;
    if (address) {
      try {
        const response = await fetch(`http://${address}:${server.backendPort()}/health`, {
          signal: AbortSignal.timeout(3000),
          cache: 'no-store',
        });
        if (response.ok) return;
      } catch {
        // not listening yet
      }
    }
    if (Date.now() >= deadline)
      throw new Error(
        `The backend did not answer /health within ${START_TIMEOUT_MS / 60_000} minutes.`,
      );
    await sleep(2000);
  }
}

function proxyLabels(id: string, slug: string): Record<string, string> {
  const url = new URL(server.backendUrl(slug));
  // An https address gets a Let's Encrypt certificate from the proxy (resolver "le").
  const tls = url.protocol === 'https:';
  return {
    'traefik.enable': 'true',
    'traefik.docker.network': server.network(),
    [`traefik.http.routers.${id}.rule`]: `Host(\`${url.hostname}\`)`,
    [`traefik.http.routers.${id}.entrypoints`]: tls ? 'websecure' : 'web',
    ...(tls ? { [`traefik.http.routers.${id}.tls.certresolver`]: 'le' } : {}),
    [`traefik.http.routers.${id}.service`]: id,
    [`traefik.http.services.${id}.loadbalancer.server.port`]: String(server.backendPort()),
    // During a change two containers serve the store; only one that answers gets traffic.
    [`traefik.http.services.${id}.loadbalancer.healthcheck.path`]: '/health',
    [`traefik.http.services.${id}.loadbalancer.healthcheck.interval`]: '5s',
  };
}

/**
 * Starts a container with `spec`; once it answers, removes the containers it replaces.
 * If it never answers, it is removed and the previous container keeps serving.
 */
function rollout(id: string, labels: Record<string, string>, spec: ServiceSpec): Operation {
  const slug = labels.store;
  if (!slug) throw new Error(`Service ${id} has no store label.`);
  return track(() =>
    serial(id, async () => {
      rollouts.add(id);
      try {
        await ensureNetwork();
        await ensureImage(spec.image);
        const previous = await listContainers(`${SERVICE_LABEL}=${id}`);
        const name = `${id}-r${Date.now().toString(36)}`;
        const created = await docker<{ Id: string }>(
          'POST',
          `/containers/create?name=${encodeURIComponent(name)}`,
          {
            Image: spec.image,
            Env: [...(await resolveEnv(spec.env)), `PORT=${server.backendPort()}`],
            Labels: {
              ...storeLabelsOf(labels),
              [SERVICE_LABEL]: id,
              [SPEC_LABEL]: JSON.stringify(spec),
              'framework.updated': new Date().toISOString(),
              ...proxyLabels(id, slug),
            },
            HostConfig: hostConfig(true),
          },
        );
        await docker('POST', `/containers/${created.Id}/start`);
        try {
          await waitUntilHealthy(created.Id);
        } catch (error) {
          const logs = tailLines(await containerLogs(created.Id, 200), 200);
          await writeFileAtomic(
            failedLogPath(id),
            `${new Date().toISOString()} ${errorText(error)}\n\n${logs}\n`,
          );
          await removeContainer(created.Id);
          throw new Error(`${errorText(error)} Last output:\n${tailLines(logs, 12)}`);
        }
        await removeFile(failedLogPath(id));
        for (const old of previous) {
          await stopContainer(old.Id);
          await removeContainer(old.Id);
        }
      } finally {
        rollouts.delete(id);
      }
    }),
  );
}

const specOf = (service: RunService): ServiceSpec => ({
  image: service.template.containers[0].image,
  env: service.template.containers[0].env ?? [],
});

export function createService(
  _region: string,
  id: string,
  input: { image: string; env: EnvVar[]; labels: Record<string, string> },
): Promise<Operation> {
  return Promise.resolve(rollout(id, input.labels, { image: input.image, env: input.env }));
}

/** Replaces environment variables on a running service; a new container takes over. */
export function updateServiceEnv(
  service: RunService,
  changes: Record<string, string>,
): Promise<Operation> {
  const spec = specOf(service);
  const kept = spec.env.filter((entry) => !(entry.name in changes));
  const env = [...kept, ...Object.entries(changes).map(([name, value]) => plainEnv(name, value))];
  return Promise.resolve(rollout(service.name, service.labels ?? {}, { ...spec, env }));
}

/** Puts the service on another image and/or a complete new environment. */
export function updateServiceContainer(
  service: RunService,
  changes: { image?: string; env?: EnvVar[] },
): Promise<Operation> {
  const spec = specOf(service);
  return Promise.resolve(
    rollout(service.name, service.labels ?? {}, {
      image: changes.image ?? spec.image,
      env: changes.env ?? spec.env,
    }),
  );
}

/** Stops the backend: its container is stopped (requests get 503 from the proxy). Nothing is deleted. */
export function pauseService(service: RunService): Promise<Operation> {
  return Promise.resolve(
    track(() =>
      serial(service.name, async () => {
        for (const container of await listContainers(`${SERVICE_LABEL}=${service.name}`))
          await stopContainer(container.Id);
      }),
    ),
  );
}

/** Starts a paused backend again. */
export function resumeService(service: RunService): Promise<Operation> {
  return Promise.resolve(
    track(() =>
      serial(service.name, async () => {
        const [current, ...older] = await listContainers(`${SERVICE_LABEL}=${service.name}`);
        for (const container of older) await removeContainer(container.Id);
        if (current && current.State !== 'running')
          await docker('POST', `/containers/${current.Id}/start`);
      }),
    ),
  );
}

export const isPaused = (service: RunService) =>
  service.scaling?.scalingMode === 'MANUAL' && (service.scaling.manualInstanceCount ?? 0) === 0;

/** Starts a fresh container, so the backend restarts and reads its secrets again. */
export const restartService = (service: RunService): Promise<Operation> =>
  Promise.resolve(rollout(service.name, service.labels ?? {}, specOf(service)));

export async function deleteService(_region: string, id: string): Promise<boolean> {
  const containers = await listContainers(`${SERVICE_LABEL}=${id}`);
  for (const container of containers) await removeContainer(container.Id);
  await removeFile(failedLogPath(id));
  return containers.length > 0;
}

/** Store backends are public through the proxy; nothing to grant. */
export async function allowPublicAccess(_region: string, _id: string): Promise<void> {}

/** The image new store backends run when no backend release is chosen. */
export async function backendImage(): Promise<string> {
  const image = server.image();
  if (!image) {
    throw new Error(
      'No backend release was chosen and BACKEND_IMAGE is not set. Choose a backend release (upload one under Releases).',
    );
  }
  return image;
}

// --- Jobs (one-off containers: migrations, admin user, catalog) -------------------------

export interface RunJob {
  name: string;
  labels?: Record<string, string>;
  template: {
    template: { containers: Container[]; timeoutSeconds?: number; [key: string]: unknown };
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

const JOB_LABEL = 'framework.job';
const jobPath = (id: string) => dataPath('jobs', `${id}.json`);
const seconds = (timeout: string | undefined, fallback: number) =>
  Number(/^(\d+)s$/.exec(timeout ?? '')?.[1] ?? fallback);

export const getJob = (_region: string, id: string) => readJson<RunJob>(jobPath(id));

export function createJob(
  _region: string,
  id: string,
  input: { image: string; args: string[]; env: EnvVar[]; labels: Record<string, string> },
): Promise<Operation> {
  return Promise.resolve(
    track(async () => {
      await ensureImage(input.image);
      const job: RunJob = {
        name: id,
        labels: input.labels,
        template: {
          template: {
            containers: [{ image: input.image, args: input.args, env: input.env }],
            timeoutSeconds: 900,
          },
        },
      };
      await writeFileAtomic(jobPath(id), JSON.stringify(job));
    }),
  );
}

/** Points the setup job at another image and/or environment, for the next run. */
export function updateJob(
  job: RunJob,
  changes: { image?: string; env?: EnvVar[] },
): Promise<Operation> {
  return Promise.resolve(
    track(async () => {
      const [current, ...others] = job.template.template.containers;
      const container = {
        ...current,
        ...(changes.image ? { image: changes.image } : {}),
        ...(changes.env ? { env: changes.env } : {}),
      };
      await ensureImage(container.image);
      await writeFileAtomic(
        jobPath(job.name),
        JSON.stringify({
          ...job,
          template: {
            ...job.template,
            template: { ...job.template.template, containers: [container, ...others] },
          },
        }),
      );
    }),
  );
}

/**
 * Starts one execution of a job, optionally with other arguments (e.g. `user -e … -p …`)
 * and a longer time limit than the job's own.
 */
export async function runJob(
  _region: string,
  id: string,
  args?: string[],
  timeout?: string,
): Promise<Operation> {
  const job = await getJob('local', id);
  if (!job) throw new Error(`The setup job ${id} does not exist. Run the migrations step again.`);
  const container = job.template.template.containers[0];
  await ensureNetwork();
  await ensureImage(container.image);

  // Keep the last few finished runs for their logs.
  const earlier = await listContainers(`${JOB_LABEL}=${id}`);
  for (const old of earlier.slice(4)) if (old.State !== 'running') await removeContainer(old.Id);

  const limit = seconds(timeout, job.template.template.timeoutSeconds ?? 900);
  const created = await docker<{ Id: string }>(
    'POST',
    `/containers/create?name=${encodeURIComponent(`${id}-x${Date.now().toString(36)}`)}`,
    {
      Image: container.image,
      Cmd: args ?? container.args,
      Env: await resolveEnv(container.env ?? []),
      Labels: {
        ...storeLabelsOf(job.labels ?? {}),
        [JOB_LABEL]: id,
        'framework.deadline': new Date(Date.now() + limit * 1000).toISOString(),
      },
      HostConfig: hostConfig(false),
    },
  );
  await docker('POST', `/containers/${created.Id}/start`);
  return finished({ name: `executions/${created.Id}` });
}

/**
 * Runs a one-off container that belongs to no saved job, e.g. copying a database with
 * pg_dump. It is followed like a job execution (getExecution), and its output is served
 * as the logs of job `id`.
 */
export async function runTask(
  id: string,
  input: {
    image: string;
    cmd: string[];
    env: Record<string, string>;
    labels: Record<string, string>;
    timeoutSeconds: number;
  },
): Promise<string> {
  await ensureNetwork();
  await ensureImage(input.image);
  const earlier = await listContainers(`${JOB_LABEL}=${id}`);
  for (const old of earlier.slice(2)) if (old.State !== 'running') await removeContainer(old.Id);
  const created = await docker<{ Id: string }>(
    'POST',
    `/containers/create?name=${encodeURIComponent(`${id}-x${Date.now().toString(36)}`)}`,
    {
      Image: input.image,
      Cmd: input.cmd,
      Env: Object.entries(input.env).map(([name, value]) => `${name}=${value}`),
      Labels: {
        ...storeLabelsOf(input.labels),
        [JOB_LABEL]: id,
        'framework.deadline': new Date(Date.now() + input.timeoutSeconds * 1000).toISOString(),
      },
      HostConfig: hostConfig(false),
    },
  );
  await docker('POST', `/containers/${created.Id}/start`);
  return `executions/${created.Id}`;
}

export async function getExecution(name: string): Promise<RunExecution> {
  const id = name.split('/').pop() ?? name;
  const container = await inspectContainer(id);
  if (!container)
    return { name, taskCount: 1, failedCount: 1, completionTime: new Date().toISOString() };
  const { State } = container;
  if (State.Running || State.Status === 'created') {
    const deadline = Date.parse(container.Config.Labels['framework.deadline'] ?? '');
    if (deadline && Date.now() > deadline) {
      await docker('POST', `/containers/${id}/kill`).catch(() => undefined);
      return { name, taskCount: 1, cancelledCount: 1, completionTime: new Date().toISOString() };
    }
    return { name, taskCount: 1 };
  }
  return State.ExitCode === 0
    ? { name, taskCount: 1, succeededCount: 1, completionTime: State.FinishedAt }
    : { name, taskCount: 1, failedCount: 1, completionTime: State.FinishedAt };
}

export async function deleteJob(_region: string, id: string): Promise<boolean> {
  const executions = await listContainers(`${JOB_LABEL}=${id}`);
  for (const execution of executions) await removeContainer(execution.Id);
  return (await removeFile(jobPath(id))) || executions.length > 0;
}

// --- Logs -------------------------------------------------------------------------------

/** Where the builder's pages link for logs; served by /api/logs. */
export const consoleJobUrl = (_region: string, id: string) =>
  `/api/logs?job=${encodeURIComponent(id)}`;

export const consoleServiceUrl = (_region: string, id: string) =>
  `/api/logs?service=${encodeURIComponent(id)}`;

/** The backend's recent output; after a failed start, what the failed container printed. */
export async function serviceLogs(id: string, lines = 500): Promise<string> {
  const [current] = await listContainers(`${SERVICE_LABEL}=${id}`);
  const failed = await fs.readFile(failedLogPath(id), 'utf8').catch(() => '');
  const parts: string[] = [];
  if (failed) parts.push(`=== Last failed start ===\n${failed}`);
  if (current)
    parts.push(
      `=== ${current.Names[0]?.replace(/^\//, '')} (${current.Status}) ===\n${await containerLogs(current.Id, lines)}`,
    );
  return parts.join('\n\n') || 'This store has no backend container.';
}

/** Output of the setup job's runs, newest first. */
export async function jobLogs(id: string, lines = 500): Promise<string> {
  const executions = await listContainers(`${JOB_LABEL}=${id}`);
  if (executions.length === 0) return 'The setup job has not run yet.';
  const parts: string[] = [];
  for (const execution of executions.slice(0, 3)) {
    parts.push(
      `=== ${execution.Names[0]?.replace(/^\//, '')} (${execution.Status}) ===\n${await containerLogs(execution.Id, lines)}`,
    );
  }
  return parts.join('\n\n');
}

// --- Objects (uploaded release archives) ------------------------------------------------

const objectPath = (object: string) => dataPath('objects', object);

export async function getObjectInfo(object: string): Promise<{ size: number } | null> {
  try {
    const stat = await fs.stat(objectPath(object));
    return { size: stat.size };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export const downloadObject = (object: string) => fs.readFile(objectPath(object));

export const uploadObject = (object: string, data: Buffer) =>
  writeFileAtomic(objectPath(object), data);

export const deleteObject = (object: string) => removeFile(objectPath(object));

/** Saves an upload as it streams in, refusing anything larger than `maxBytes`. */
export async function receiveObject(
  object: string,
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<number> {
  const target = objectPath(object);
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${randomUUID()}.part`;
  let received = 0;
  try {
    await pipeline(
      Readable.fromWeb(body as unknown as WebReadableStream<Uint8Array>),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          received += chunk.length;
          if (received > maxBytes) throw new Error('The upload is larger than announced.');
          yield chunk;
        }
      },
      createWriteStream(temporary, { mode: 0o600 }),
    );
    await fs.rename(temporary, target);
    return received;
  } catch (error) {
    await removeFile(temporary).catch(() => false);
    throw error;
  }
}

// --- Image builds -----------------------------------------------------------------------

export interface ImageBuild {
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
  failureInfo?: { detail?: string };
  results?: { images?: Array<{ name?: string; digest?: string }> };
  startTime?: string;
  finishTime?: string;
}

const BUILD_TIMEOUT_MS = 30 * 60_000;
const buildPath = (id: string) => dataPath('builds', `${id}.json`);
export const buildLogPath = (id: string) => dataPath('builds', `${id}.log`);

async function runBuild(
  id: string,
  input: { object: string; dockerfile: string; image: string },
): Promise<void> {
  const save = (build: ImageBuild) => writeFileAtomic(buildPath(id), JSON.stringify(build));
  const startTime = new Date().toISOString();
  await save({ id, status: 'WORKING', startTime });
  const log = createWriteStream(buildLogPath(id), { flags: 'a', mode: 0o600 });
  await new Promise((resolve) => log.once('open', resolve));
  const code = await new Promise<number | 'timeout'>((resolve, reject) => {
    // The archive is the build context, sent to Docker on stdin.
    const child = spawn(
      'docker',
      ['build', '--progress=plain', '-f', input.dockerfile, '-t', input.image, '-'],
      {
        env: { ...process.env, DOCKER_HOST: `unix://${server.dockerSocket()}` },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      resolve('timeout');
    }, BUILD_TIMEOUT_MS);
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    createReadStream(objectPath(input.object)).pipe(child.stdin);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode ?? 1);
    });
  });
  log.end();
  const finishTime = new Date().toISOString();
  if (code === 0) {
    await save({
      id,
      status: 'SUCCESS',
      startTime,
      finishTime,
      results: { images: [{ name: input.image }] },
    });
    return;
  }
  const output = await fs.readFile(buildLogPath(id), 'utf8').catch(() => '');
  await save({
    id,
    status: code === 'timeout' ? 'TIMEOUT' : 'FAILURE',
    startTime,
    finishTime,
    failureInfo: { detail: tailLines(output, 12) },
  });
}

/**
 * Builds a container image from a release archive on this server. Builds run one at a
 * time, so two large builds never compete for the server's memory. Returns the build id.
 */
export async function startImageBuild(input: {
  object: string;
  dockerfile: string;
  image: string;
}): Promise<string> {
  const id = randomUUID();
  await writeFileAtomic(buildPath(id), JSON.stringify({ id, status: 'QUEUED' } satisfies ImageBuild));
  activeBuilds.add(id);
  void serial('image-builds', () =>
    runBuild(id, input).catch(async (error) => {
      await writeFileAtomic(
        buildPath(id),
        JSON.stringify({
          id,
          status: 'INTERNAL_ERROR',
          finishTime: new Date().toISOString(),
          failureInfo: { detail: errorText(error) },
        } satisfies ImageBuild),
      );
    }),
  ).finally(() => activeBuilds.delete(id));
  return id;
}

export async function getBuild(id: string): Promise<ImageBuild> {
  const build = await readJson<ImageBuild>(buildPath(id));
  if (!build) return { id, status: 'EXPIRED', failureInfo: { detail: 'The build record is gone.' } };
  if ((build.status === 'QUEUED' || build.status === 'WORKING') && !activeBuilds.has(id)) {
    const lost: ImageBuild = {
      ...build,
      status: 'INTERNAL_ERROR',
      failureInfo: { detail: 'The builder restarted during the build. Upload the release again.' },
    };
    await writeFileAtomic(buildPath(id), JSON.stringify(lost));
    return lost;
  }
  return build;
}

export async function buildLog(id: string): Promise<string> {
  return fs.readFile(buildLogPath(id), 'utf8').catch(() => 'No build output yet.');
}

/** Removes a release's image from this server; an image a container still uses stays. */
export async function deleteImage(image: string): Promise<void> {
  await docker('DELETE', `/images/${encodeURIComponent(image)}`).catch(() => undefined);
}
