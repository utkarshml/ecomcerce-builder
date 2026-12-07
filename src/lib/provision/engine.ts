import { decrypt } from '../crypto';
import { query, withClient } from '../db';
import { findStore, listSteps, loadStoreView, updateStore, type StoreView } from '../stores';
import { ReleaseError, usableRelease, type ReleaseRow } from '../releases';
import { getProvisionStep, type StepOutcome } from './steps';
import { gitDeploysConfigured } from './vercel';

/**
 * Moves a store's setup forward by one tick: runs the first unfinished step once and
 * saves what it reports. The status page calls this every few seconds, which is what
 * lets a multi-minute setup run from an ordinary Next.js app with no worker process.
 */
export async function advanceStore(storeId: string): Promise<StoreView | null> {
  return withClient(async (client) => {
    // Two browser tabs (or a slow tick overlapping the next) must not run a step twice.
    const lock = await client.query<{ locked: boolean }>(
      'select pg_try_advisory_lock(hashtext($1::text)) as locked',
      [storeId],
    );
    if (!lock.rows[0].locked) return loadStoreView(storeId);

    try {
      const store = await findStore(storeId);
      if (!store) return null;
      if (store.status !== 'provisioning') return loadStoreView(storeId);

      const steps = await listSteps(store.id);
      const current = steps.find((step) => step.status !== 'done');
      if (!current) {
        await updateStore(store.id, { status: 'ready' });
        return loadStoreView(storeId);
      }

      const definition = getProvisionStep(current.key);
      let outcome: StepOutcome;
      if (!definition) {
        outcome = { status: 'failed', detail: `Unknown setup step "${current.key}".` };
      } else {
        try {
          outcome = await definition.run({
            store,
            databaseUrl: decrypt(store.database_url_enc),
            data: current.data ?? {},
          });
        } catch (error) {
          outcome = {
            status: 'failed',
            detail: error instanceof Error ? error.message : String(error),
          };
        }
      }

      await query(
        `update builder_store_steps
            set status = $3::text,
                detail = $4,
                data = $5::jsonb,
                started_at = coalesce(started_at, now()),
                finished_at = case when $3::text = 'done' then now() else null end
          where store_id = $1 and key = $2`,
        [
          store.id,
          current.key,
          outcome.status,
          outcome.detail ?? null,
          JSON.stringify(outcome.data ?? {}),
        ],
      );

      // Ready once nothing else is left (shops created before a step existed have it recorded as done).
      const isLast = steps.every((step) => step.key === current.key || step.status === 'done');
      await updateStore(store.id, {
        ...outcome.store,
        ...(outcome.status === 'failed' ? { status: 'failed' } : {}),
        ...(outcome.status === 'done' && isLast ? { status: 'ready' } : {}),
      });

      return loadStoreView(storeId);
    } finally {
      await client.query('select pg_advisory_unlock(hashtext($1::text))', [storeId]);
    }
  });
}

/** The request made sense but cannot be done in the store's current state. */
export class StoreActionError extends Error {}

/** Steps that apply each kind of change, in order. */
export const RERUN = {
  /** A new backend version: migrate with the new code, then move the container to it. */
  backendVersion: ['migrate', 'backend', 'connect'],
  /** Changed backend variables (bucket, Redis, custom): restart the container with them. */
  backendEnv: ['backend'],
  /** A new storefront version, changed settings or storefront variables: deploy again. */
  storefront: ['storefront', 'domain', 'connect'],
  /** Loading regions or demo data into a running shop. */
  catalog: ['catalog'],
} as const;

/**
 * Runs some setup steps again, through the same machinery as setup, so the store page
 * shows the progress. Only for a store whose setup got past those steps.
 */
async function rerunSteps(storeId: string, keys: readonly string[]): Promise<StoreView | null> {
  const store = await findStore(storeId);
  if (!store) return null;
  if (store.status !== 'ready' && store.status !== 'failed') {
    throw new StoreActionError(
      store.status === 'provisioning'
        ? 'The store is still being set up or deployed. Wait for it to finish.'
        : 'This store is being deleted.',
    );
  }
  const steps = await listSteps(store.id);
  const first = Math.min(
    ...steps.filter((step) => keys.includes(step.key)).map((step) => step.position),
  );
  if (steps.some((step) => step.position < first && step.status !== 'done')) {
    throw new StoreActionError(
      'Setup has not got that far yet. Finish it first (press Retry on the store page).',
    );
  }
  await query(
    `update builder_store_steps set status = 'pending', detail = null, data = '{}', started_at = null, finished_at = null
      where store_id = $1 and key = any($2)`,
    [store.id, [...keys]],
  );
  await updateStore(store.id, { status: 'provisioning' });
  return loadStoreView(storeId);
}

/** Loads the selling regions, or the demo catalog, into a shop that is already running. */
export async function loadCatalog(
  storeId: string,
  mode: 'markets' | 'demo',
): Promise<StoreView | null> {
  const store = await findStore(storeId);
  if (!store) return null;
  const previous = store.catalog;
  await updateStore(store.id, { catalog: mode });
  try {
    return await rerunSteps(storeId, RERUN.catalog);
  } catch (error) {
    await updateStore(store.id, { catalog: previous });
    throw error;
  }
}

/** Builds and publishes the storefront again (latest settings, variables and the selected release). */
export const redeployStorefront = (storeId: string) => rerunSteps(storeId, RERUN.storefront);

/** Restarts the backend with the shop's current variables (bucket, Redis, custom ones). */
export const applyBackendEnv = (storeId: string) => rerunSteps(storeId, RERUN.backendEnv);

/**
 * Moves a shop to other releases. `null` means the default source: the reference
 * backend image, or the Git branch for the storefront. Leaving a key out keeps it.
 */
export async function deployVersions(
  storeId: string,
  change: { backendReleaseId?: string | null; storefrontReleaseId?: string | null },
): Promise<StoreView | null> {
  const store = await findStore(storeId);
  if (!store) return null;
  let newFrontend: ReleaseRow | null = null;
  try {
    if (change.backendReleaseId)
      await usableRelease(change.backendReleaseId, 'backend', { allowBuilding: true });
    if (change.storefrontReleaseId)
      newFrontend = await usableRelease(change.storefrontReleaseId, 'storefront', {
        theme: store.theme,
      });
  } catch (error) {
    if (error instanceof ReleaseError) throw new StoreActionError(error.message);
    throw error;
  }
  if (change.storefrontReleaseId === null && !gitDeploysConfigured()) {
    throw new StoreActionError(
      'Git deploys are not set up (STOREFRONT_GIT_REPO), so the storefront needs a release.',
    );
  }

  const backendChanged =
    change.backendReleaseId !== undefined && change.backendReleaseId !== store.backend_release_id;
  const storefrontChanged =
    change.storefrontReleaseId !== undefined &&
    change.storefrontReleaseId !== store.storefront_release_id;
  if (!backendChanged && !storefrontChanged)
    throw new StoreActionError('The shop already runs these versions.');

  const keys = [
    ...new Set([
      ...(backendChanged ? RERUN.backendVersion : []),
      ...(storefrontChanged ? RERUN.storefront : []),
    ]),
  ];
  // Record the new versions before the steps start, and put the old ones back if the
  // deploy is refused, so the shop never runs a mix it was not asked to run.
  // A standalone frontend is the theme: the shop takes its name.
  const theme =
    storefrontChanged && newFrontend?.info?.layout === 'standalone'
      ? newFrontend.info.app?.name
      : undefined;
  await updateStore(store.id, {
    ...(backendChanged ? { backend_release_id: change.backendReleaseId ?? null } : {}),
    ...(storefrontChanged ? { storefront_release_id: change.storefrontReleaseId ?? null } : {}),
    ...(theme ? { theme } : {}),
  });
  try {
    return await rerunSteps(storeId, keys);
  } catch (error) {
    await updateStore(store.id, {
      backend_release_id: store.backend_release_id,
      storefront_release_id: store.storefront_release_id,
      theme: store.theme,
    });
    throw error;
  }
}

/** Puts a failed setup back in motion: the failed step starts again from scratch. */
export async function retryStore(storeId: string): Promise<StoreView | null> {
  const store = await findStore(storeId);
  if (!store) return null;
  if (store.status === 'failed') {
    await query(
      `update builder_store_steps set status = 'pending', detail = null, data = '{}', started_at = null, finished_at = null
        where store_id = $1 and status = 'failed'`,
      [store.id],
    );
    await updateStore(store.id, { status: 'provisioning' });
  }
  return loadStoreView(storeId);
}
