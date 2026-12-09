import { releaseSharedRedis } from '../services';
import { deleteStoreRecord, updateStore, type StoreRow } from '../stores';
import * as runtime from './runtime';
import { resourceNames } from './names';
import * as vercel from './vercel';

/**
 * Day-to-day control of a store's backend container after setup: see its state,
 * pause it, resume it, restart it, and take the whole store down.
 */

export type BackendState = 'running' | 'paused' | 'updating' | 'error' | 'missing';

export interface BackendStatus {
  state: BackendState;
  /** Why the backend is in an error state, as Docker reports it. */
  message: string | null;
  url: string | null;
  revision: string | null;
  updatedAt: string | null;
  logsUrl: string;
}

export type BackendAction = 'pause' | 'resume' | 'restart';

/** The request made sense but cannot be done in the backend's current state. */
export class ActionNotPossible extends Error {}

/** How long an action waits for the container before reporting "still updating". */
const SETTLE_MS = 40_000;

function describe(store: StoreRow, service: runtime.RunService | null): BackendStatus {
  const names = resourceNames(store.slug);
  const base = {
    url: null,
    revision: null,
    updatedAt: null,
    logsUrl: runtime.consoleServiceUrl(store.region, names.service),
  };
  if (!service) return { ...base, state: 'missing', message: null };

  const details = {
    ...base,
    url: service.urls?.[0] ?? service.uri ?? null,
    revision: service.latestReadyRevision?.split('/').pop() ?? null,
    updatedAt: service.updateTime ?? null,
  };
  if (service.reconciling) return { ...details, state: 'updating', message: null };
  if (runtime.isPaused(service)) return { ...details, state: 'paused', message: null };
  if (
    service.terminalCondition?.state &&
    service.terminalCondition.state !== 'CONDITION_SUCCEEDED'
  ) {
    return {
      ...details,
      state: 'error',
      message: service.terminalCondition.message ?? 'The backend container is not ready.',
    };
  }
  return { ...details, state: 'running', message: null };
}

/** True when the store's backend answers its health check within `timeoutMs`. */
async function answers(url: string, timeoutMs: number): Promise<boolean> {
  try {
    const response = await fetch(`${url}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * The backend's state, read from Docker itself rather than from what the builder remembers.
 *
 * With `probe`, a container Docker calls running only counts as running once it really
 * answers. That matters right after a resume or restart: Docker reports running while
 * the container is still starting, and visitors get errors for up to half a minute.
 * The probe wakes a sleeping container, so it is used only while waiting for a start,
 * never for simply showing the page.
 */
export async function backendStatus(
  store: StoreRow,
  options: { probe?: boolean } = {},
): Promise<BackendStatus> {
  const service = await runtime.getService(store.region, resourceNames(store.slug).service);
  const status = describe(store, service);
  // Keep the builder's own flag in step, e.g. after someone stopped the container by hand.
  const paused = status.state === 'paused';
  if (service && status.state !== 'updating' && paused !== store.paused)
    await updateStore(store.id, { paused });

  if (
    options.probe &&
    status.state === 'running' &&
    status.url &&
    !(await answers(status.url, 8000))
  ) {
    return { ...status, state: 'updating' };
  }
  return status;
}

/**
 * Applies an action and waits until it has taken effect: for pause, until the container has
 * finished the change; for resume and restart, until the store answers again. If that
 * takes longer than the wait, the state comes back as "updating" and the page keeps
 * checking with `probe`.
 */
export async function controlBackend(
  store: StoreRow,
  action: BackendAction,
): Promise<BackendStatus> {
  const deadline = Date.now() + SETTLE_MS;
  const service = await runtime.getService(store.region, resourceNames(store.slug).service);
  if (!service)
    throw new ActionNotPossible(
      'This store has no backend container on this server. Run the setup again, or delete the store.',
    );

  const paused = runtime.isPaused(service);
  let operation: runtime.Operation | null = null;
  if (action === 'pause') {
    if (!paused) operation = await runtime.pauseService(service);
    await updateStore(store.id, { paused: true });
  } else if (action === 'resume') {
    if (paused) operation = await runtime.resumeService(service);
    await updateStore(store.id, { paused: false });
  } else {
    if (paused)
      throw new ActionNotPossible('The backend is paused. Resume it instead of restarting it.');
    operation = await runtime.restartService(service);
  }
  const expected = {
    ...store,
    paused: action === 'pause' ? true : action === 'resume' ? false : store.paused,
  };

  if (operation) {
    const finished = await runtime.waitForOperation(operation.name, SETTLE_MS);
    if (finished.error)
      throw new Error(`Could not ${action} the backend: ${finished.error.message}`);
    if (!finished.done) return { ...(await backendStatus(expected)), state: 'updating' };
  }
  if (action === 'pause') return backendStatus(expected);

  // Started again: report "running" only once visitors would get an answer.
  for (;;) {
    const status = await backendStatus(expected, { probe: true });
    if (status.state !== 'updating' || Date.now() >= deadline) return status;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

export interface TeardownProgress {
  done: boolean;
  /** What is still being removed, for the progress message. */
  remaining: string[];
}

/**
 * Removes everything the builder created for a store: the backend container, the setup
 * job, the secrets and the storefront project. The owner's database is never touched.
 *
 * Deleting containers takes a little while, so this is called repeatedly: each call
 * requests deletion of whatever still exists, and only when nothing is left does it
 * remove the store from the builder. A call that fails halfway can simply be repeated.
 */
export async function teardownStore(store: StoreRow): Promise<TeardownProgress> {
  if (store.status !== 'deleting') await updateStore(store.id, { status: 'deleting' });
  const names = resourceNames(store.slug);
  const remaining: string[] = [];

  if (store.vercel_project_id && vercel.vercelConfigured()) {
    await vercel.deleteProject(store.vercel_project_id);
  } else if (store.vercel_project_id) {
    throw new Error(
      'This store has a storefront on Vercel, but VERCEL_TOKEN is not set, so the builder cannot remove it. Set the token and try again.',
    );
  }

  // A second delete request for a resource that is already being deleted is rejected
  // by Docker; that only means "still in progress".
  const stillThere = async (
    label: string,
    exists: () => Promise<unknown>,
    remove: () => Promise<boolean>,
  ) => {
    if (!(await exists())) return;
    remaining.push(label);
    await remove().catch((error) => {
      if (!(error instanceof runtime.RuntimeError) || ![400, 409].includes(error.status))
        throw error;
    });
  };
  await stillThere(
    'backend container',
    () => runtime.getService(store.region, names.service),
    () => runtime.deleteService(store.region, names.service),
  );
  await stillThere(
    'setup job',
    () => runtime.getJob(store.region, names.job),
    () => runtime.deleteJob(store.region, names.job),
  );
  if (remaining.length > 0) return { done: false, remaining };

  // Secrets go last: until the container is gone it may still start and read them.
  // The shop's own secret variables (Redis URL, bucket key…) carry the store label.
  const labelled = await runtime.listSecretIds('store', store.slug);
  for (const secret of new Set([
    names.databaseUrlSecret,
    names.databaseCaSecret,
    names.jwtSecret,
    names.cookieSecret,
    ...labelled,
  ])) {
    await runtime.deleteSecret(secret);
  }
  // Empty its database on the shared Redis, so the next shop given that number starts clean.
  await releaseSharedRedis(store).catch((error) =>
    console.error('[builder] could not empty the shared Redis database:', error),
  );
  await deleteStoreRecord(store.id);
  return { done: true, remaining: [] };
}
