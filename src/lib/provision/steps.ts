import { decrypt, encrypt, randomToken } from '../crypto';
import { findDatabaseServer, serverUrl, shopDatabaseName } from '../database-servers';
import { backendEnv, corsEnv, corsFrom, listEnvRows, sameEnv, storefrontOwnEnv } from '../env';
import { saveRedis } from '../services';
import { server } from '../settings';
import { vercelRegionFor } from '../regions';
import {
  refreshRelease,
  releaseFiles,
  usableRelease,
  ReleaseError,
  type ReleaseRow,
} from '../releases';
import { deployableOverrides } from '../store-settings';
import { findStore, updateStore, type StorePatch, type StoreRow } from '../stores';
import { getStoreTheme } from '../themes';
import { adminUserExists, checkDatabase, ensureDatabase, readPublishableKey } from './database';
import * as runtime from './runtime';
import { resourceNames, storeLabels } from './names';
import * as vercel from './vercel';

/**
 * The steps that turn a wizard submission into a running store, in order.
 *
 * A step's `run` is called once per tick (the status page polls). It must return
 * quickly: slow work (migrations, container start, storefront build) is started on
 * this server (Docker) or Vercel, and later ticks only check on it. `data` is the step's own
 * memory between ticks. Every step can run again from scratch after a failure, so
 * each one reuses what an earlier attempt already created.
 */

export interface StepContext {
  store: StoreRow;
  /** The owner's database URL, decrypted. */
  databaseUrl: string;
  /** What this step saved on its previous tick; empty on the first one. */
  data: Record<string, unknown>;
}

export interface StepOutcome {
  status: 'done' | 'running' | 'failed';
  detail?: string;
  data?: Record<string, unknown>;
  store?: StorePatch;
}

export interface ProvisionStep {
  key: string;
  title: string;
  description: string;
  run(context: StepContext): Promise<StepOutcome>;
}

const done = (detail: string, store?: StorePatch): StepOutcome => ({
  status: 'done',
  detail,
  store,
});
const running = (
  detail: string,
  data: Record<string, unknown>,
  store?: StorePatch,
): StepOutcome => ({ status: 'running', detail, data, store });
const failed = (detail: string): StepOutcome => ({ status: 'failed', detail });

/**
 * The container image the shop's backend runs: its release, or the reference service's
 * image. A release can be picked while its image is still building; then this returns
 * a message to wait with instead.
 */
async function backendImageFor(
  store: StoreRow,
): Promise<{ image: string } | { waiting: string } | { error: string }> {
  if (!store.backend_release_id) return { image: await runtime.backendImage() };
  let release: ReleaseRow;
  try {
    release = await usableRelease(store.backend_release_id, 'backend', { allowBuilding: true });
  } catch (error) {
    if (error instanceof ReleaseError) return { error: error.message };
    throw error;
  }
  if (release.status === 'building') {
    const fresh = await refreshRelease(release.id);
    if (fresh?.status === 'failed')
      return {
        error: `The backend release "${release.version}" failed to build: ${fresh.detail ?? ''}`,
      };
    if (fresh?.status !== 'ready')
      return {
        waiting: `Waiting for backend release ${release.version} to finish building on this server.`,
      };
    release = (await usableRelease(release.id, 'backend'))!;
  }
  return { image: release.image! };
}

// --- Setup job executions ---------------------------------------------------------------

/** Starts the store's setup job and returns what a later tick needs to follow it. */
async function startExecution(
  store: StoreRow,
  args?: string[],
  timeout?: string,
): Promise<Record<string, unknown>> {
  const operation = await runtime.runJob(store.region, resourceNames(store.slug).job, args, timeout);
  return { operation: operation.name, execution: operation.metadata?.name ?? null };
}

async function executionResult(
  data: Record<string, unknown>,
): Promise<'running' | 'succeeded' | 'failed'> {
  let executionName = data.execution as string | null;
  if (!executionName) {
    // The run call did not name its execution; the finished operation does.
    const operation = await runtime.getOperation(data.operation as string);
    if (!operation.done) return 'running';
    if (operation.error) return 'failed';
    executionName = operation.response?.name ?? null;
    if (!executionName) return 'succeeded';
  }
  const execution = await runtime.getExecution(executionName);
  if ((execution.failedCount ?? 0) > 0 || (execution.cancelledCount ?? 0) > 0) return 'failed';
  if ((execution.succeededCount ?? 0) >= (execution.taskCount ?? 1)) return 'succeeded';
  return execution.completionTime ? 'failed' : 'running';
}

const jobLogsHint = (store: StoreRow) =>
  `See the logs: ${runtime.consoleJobUrl(store.region, resourceNames(store.slug).job)}`;

// --- Steps ------------------------------------------------------------------------------

/**
 * Copies one Postgres database into another with pg_dump and psql, in a one-off container
 * on this server's Docker network (so it reaches framework-postgres as well as outside
 * databases). A CA certificate, when given, is checked with full verification.
 */
const COPY_SCRIPT = `set -eu
set -o pipefail
url() {
  if [ -n "$2" ]; then
    printf '%s\\n' "$2" > "$3"
    case "$1" in *\\?*) echo "$1&sslmode=verify-full&sslrootcert=$3" ;; *) echo "$1?sslmode=verify-full&sslrootcert=$3" ;; esac
  else
    echo "$1"
  fi
}
SRC=$(url "$SOURCE_URL" "\${SOURCE_CA:-}" /tmp/source-ca.pem)
DST=$(url "$TARGET_URL" "\${TARGET_CA:-}" /tmp/target-ca.pem)
echo "Copying the shop's data..."
# Older servers do not know PostgreSQL 17's transaction_timeout setting.
pg_dump --no-owner --no-privileges "$SRC" | sed '/^SET transaction_timeout/d' | psql -X -q -o /dev/null -v ON_ERROR_STOP=1 "$DST"
echo "Copied: $(psql -X -tA "$DST" -c "select count(*) from information_schema.tables where table_schema = 'public'") tables."
`;

/** Puts a shop whose data copy failed back on its old database, and starts its backend again. */
async function abandonMove(store: StoreRow): Promise<void> {
  const move = store.pending_move!;
  await updateStore(store.id, {
    database_url_enc: move.from_url_enc,
    database_ca_cert: move.from_ca_cert,
    database_server_id: move.from_server_id,
    create_database: move.from_create_database,
    pending_move: null,
  });
  const service = await runtime.getService(store.region, resourceNames(store.slug).service);
  if (service && runtime.isPaused(service)) await runtime.resumeService(service);
}

const databaseStep: ProvisionStep = {
  key: 'database',
  title: 'Check the database',
  description:
    "Create the shop's database on the chosen server (or connect to the one provided) and make sure the backend will be able to use it. When the shop moves to another database, copy its data there.",
  async run({ store, databaseUrl, data }) {
    const names = resourceNames(store.slug);
    const move = store.pending_move;

    // A data copy already running: follow it.
    if (data.phase === 'copying' && move) {
      const result = await runtime.getExecution(data.execution as string);
      const logs = runtime.consoleJobUrl(store.region, `${names.job}-dbcopy`);
      if (!result.completionTime)
        return running('Copying the shop’s data to the new database. The shop is paused meanwhile.', data);
      if (!result.succeededCount) {
        await abandonMove(store);
        return failed(
          `Copying the data failed, so the shop stays on its old database and was started again. Logs: ${logs}`,
        );
      }
      await updateStore(store.id, { pending_move: null });
      return done('Data copied to the new database. Next: migrations, then the backend restarts on it.');
    }

    let created = '';
    if (store.create_database) {
      const server = store.database_server_id
        ? await findDatabaseServer(store.database_server_id)
        : null;
      if (!server)
        return failed(
          'The saved database server this shop was to be created on is no longer in the builder. Add it again under Databases, then press Retry.',
        );
      const name = shopDatabaseName(store.slug);
      const outcome = await ensureDatabase(serverUrl(server), server.ca_cert, name);
      created =
        outcome === 'created'
          ? `Created database "${name}" on ${server.name}. `
          : `Database "${name}" was already on ${server.name}. `;
    }
    const check = await checkDatabase(databaseUrl, store.database_ca_cert);
    if (!check.ok) {
      if (move) await abandonMove(store);
      return failed(
        `${check.error ?? 'The database check failed.'}${move ? ' The shop stays on its old database.' : ''}`,
      );
    }

    if (move?.copy) {
      // Never copy over data: the target must still be empty.
      if (check.tables) {
        await abandonMove(store);
        return failed(
          `The new database is not empty (${check.tables} tables), so nothing was copied and the shop stays on its old database.`,
        );
      }
      // Stop the backend first, so no order is written to the old database after the copy.
      const service = await runtime.getService(store.region, names.service);
      if (service && !runtime.isPaused(service)) {
        const paused = await runtime.waitForOperation(
          (await runtime.pauseService(service)).name,
          40_000,
        );
        if (paused.error) return failed(`Could not pause the backend: ${paused.error.message}`);
      }
      const execution = await runtime.runTask(`${names.job}-dbcopy`, {
        image: 'postgres:17-alpine',
        cmd: ['sh', '-c', COPY_SCRIPT],
        env: {
          SOURCE_URL: decrypt(move.from_url_enc),
          SOURCE_CA: move.from_ca_cert ?? '',
          TARGET_URL: databaseUrl,
          TARGET_CA: store.database_ca_cert ?? '',
        },
        labels: storeLabels(store.slug),
        timeoutSeconds: 3600,
      });
      return running(`${created}Copying the shop’s data to the new database. The shop is paused meanwhile.`, {
        phase: 'copying',
        execution,
      });
    }
    if (move) {
      // The new database already holds the shop's data (e.g. a restored backup).
      await updateStore(store.id, { pending_move: null });
    }

    const state = check.hasMedusaSchema
      ? 'existing Medusa data will be kept'
      : check.tables
        ? `${check.tables} existing tables`
        : 'empty';
    return done(
      `${created}PostgreSQL ${check.version} at ${check.host}, database "${check.database}" (${state}).`,
    );
  },
};

const secretsStep: ProvisionStep = {
  key: 'secrets',
  title: 'Store credentials',
  description:
    "Save the database URL and newly generated signing secrets in the builder's encrypted secret store on this server.",
  async run({ store, databaseUrl }) {
    const names = resourceNames(store.slug);
    await runtime.putSecret(names.databaseUrlSecret, databaseUrl);
    if (store.database_ca_cert)
      await runtime.putSecret(names.databaseCaSecret, `${store.database_ca_cert.trim()}\n`);
    await runtime.putSecret(names.jwtSecret, randomToken(48), { keepExisting: true });
    await runtime.putSecret(names.cookieSecret, randomToken(48), { keepExisting: true });

    // Every new shop gets its own database on this server's Redis, with caching on,
    // unless it already has a Redis (chosen on the Environment tab). Only on first setup:
    // a shop that runs without Redis keeps doing so when this step runs again.
    let redis = '';
    const hasRedis = (await listEnvRows(store.id, 'backend')).some((row) => row.name === 'REDIS_URL');
    if (!store.backend_url && !hasRedis && server.sharedRedisUrl()) {
      const check = await saveRedis(store, 'shared', undefined, true);
      if (!check.ok) return failed(`Could not set up Redis for the shop: ${check.error}`);
      const fresh = await findStore(store.id);
      redis = ` Redis: database ${fresh?.redis_db} on this server, with caching.`;
    }
    return done(`Saved, encrypted, in the secret store on this server.${redis}`);
  },
};

const migrateStep: ProvisionStep = {
  key: 'migrate',
  title: 'Run migrations',
  description:
    "Build the backend image if needed, then create the store's tables and starting data (region, sales channel, API key).",
  async run({ store, data }) {
    const names = resourceNames(store.slug);

    if (!data.phase) {
      const wanted = await backendImageFor(store);
      if ('error' in wanted) return failed(wanted.error);
      if ('waiting' in wanted) return running(wanted.waiting, {});
      const { image } = wanted;
      const env = await backendEnv(store);
      const job = await runtime.getJob(store.region, names.job);
      if (!job) {
        const operation = await runtime.createJob(store.region, names.job, {
          image,
          args: ['db:migrate'],
          env,
          labels: storeLabels(store.slug),
        });
        return running('Preparing the migration job.', {
          phase: 'creating',
          operation: operation.name,
        });
      }
      const current = job.template.template.containers[0];
      if (current?.image !== image || !sameEnv(current?.env ?? [], env)) {
        // A new backend version (or changed variables) migrates with the new code.
        const operation = await runtime.updateJob(job, { image, env });
        return running('Pointing the migration job at the selected version.', {
          phase: 'creating',
          operation: operation.name,
        });
      }
      return running('Running migrations. A new database takes a few minutes.', {
        phase: 'running',
        ...(await startExecution(store)),
      });
    }

    if (data.phase === 'creating') {
      const operation = await runtime.getOperation(data.operation as string);
      if (!operation.done) return running('Preparing the migration job.', data);
      if (operation.error)
        return failed(`The migration job could not be prepared: ${operation.error.message}`);
      return running('Running migrations. A new database takes a few minutes.', {
        phase: 'running',
        ...(await startExecution(store)),
      });
    }

    const result = await executionResult(data);
    if (result === 'running')
      return running('Running migrations. A new database takes a few minutes.', data);
    if (result === 'failed') return failed(`The migrations failed. ${jobLogsHint(store)}`);
    return done('Database schema is up to date and starting data is in place.');
  },
};

const adminStep: ProvisionStep = {
  key: 'admin',
  title: 'Create the admin user',
  description:
    "Create the shop owner's login for the store admin, where they manage products and orders.",
  async run({ store, databaseUrl, data }) {
    const email = store.contact_email;

    if (!data.operation) {
      if (await adminUserExists(databaseUrl, store.database_ca_cert, email)) {
        return done(`An admin user for ${email} already exists; its password was not changed.`, {
          admin_email: email,
        });
      }
      const password = randomToken(15);
      const started = await startExecution(store, ['user', '-e', email, '-p', password]);
      return running('Creating the admin user.', started, {
        admin_email: email,
        admin_password_enc: encrypt(password),
      });
    }

    const result = await executionResult(data);
    if (result === 'running') return running('Creating the admin user.', data);
    if (result === 'failed')
      return failed(`The admin user could not be created. ${jobLogsHint(store)}`);
    return done(`Admin login created for ${email}.`);
  },
};

/**
 * What the catalog step asks the backend's bulk seed (src/scripts/seed-bulk.ts) for.
 * Both create the five selling regions (Europe/EUR, North America/USD, India/INR,
 * Australia/AUD, Middle East/AED) with warehouses, shipping and taxes, the categories,
 * collections and tags the themes' home pages show, and the promotion codes their copy
 * mentions; existing products get prices in every currency. 'demo' adds products,
 * customers, a few orders and reviews on top.
 */
const CATALOG_SEED: Record<'markets' | 'demo', string[]> = {
  markets: ['products=0', 'customers=0', 'orders=0', 'reviews=0'],
  demo: ['products=48', 'customers=12', 'orders=12', 'reviews=48', 'concurrency=4'],
};

const catalogStep: ProvisionStep = {
  key: 'catalog',
  title: 'Load the starting catalog',
  description:
    'Add the selling regions (Europe, North America, India, Australia, Middle East) with prices in their currencies, the categories the theme shows, and demo products if chosen.',
  async run({ store, data }) {
    if (store.catalog === 'none')
      return done('Skipped: the shop starts with the sample products and one Europe region.');
    const label =
      store.catalog === 'demo' ? 'the demo catalog' : 'the selling regions and categories';

    if (!data.operation) {
      const started = await startExecution(
        store,
        ['exec', './src/scripts/seed-bulk.ts', ...CATALOG_SEED[store.catalog]],
        '1800s',
      );
      return running(`Loading ${label}. This takes a few minutes.`, started);
    }
    const result = await executionResult(data);
    if (result === 'running') return running(`Loading ${label}. This takes a few minutes.`, data);
    if (result === 'failed') {
      return failed(
        `Loading ${label} failed. The backend release needs src/scripts/seed-bulk.ts (every store-themes backend has it). ${jobLogsHint(store)}`,
      );
    }
    return done(
      store.catalog === 'demo'
        ? 'Demo catalog loaded: products, customers and reviews in five regions with their currencies.'
        : 'Selling regions loaded (Europe, North America, India, Australia, Middle East), with categories, collections and promotion codes.',
    );
  },
};

const backendStep: ProvisionStep = {
  key: 'backend',
  title: 'Start the backend container',
  description: `Start this store's own Medusa backend in a container on this server (or move it to the selected version).`,
  async run({ store, data }) {
    const names = resourceNames(store.slug);

    if (!data.operation) {
      const wanted = await backendImageFor(store);
      if ('error' in wanted) return failed(wanted.error);
      if ('waiting' in wanted) return running(wanted.waiting, {});
      const { image } = wanted;
      const service = await runtime.getService(store.region, names.service);
      if (!service) {
        const operation = await runtime.createService(store.region, names.service, {
          image,
          env: await backendEnv(store),
          labels: storeLabels(store.slug),
        });
        return running('Starting the container and waiting for it to answer. This takes about a minute.', {
          operation: operation.name,
        });
      }
      const env = [...(await backendEnv(store)), ...corsFrom(service)];
      const current = service.template.containers[0];
      if (current?.image !== image || !sameEnv(current?.env ?? [], env)) {
        const operation = await runtime.updateServiceContainer(service, { image, env });
        return running('Starting the selected version; the current container keeps serving until it answers.', {
          operation: operation.name,
        });
      }
    }

    if (data.operation) {
      const operation = await runtime.getOperation(data.operation as string);
      if (!operation.done)
        return running('Starting the container. This takes about a minute.', data);
      if (operation.error) {
        return failed(
          `The backend did not start: ${operation.error.message}`,
        );
      }
    }

    await runtime.allowPublicAccess(store.region, names.service);
    const service = await runtime.getService(store.region, names.service);
    const url = service?.urls?.[0] ?? service?.uri;
    if (!url) return failed('The backend started but has no public address.');
    return done(`Running at ${url}`, { backend_url: url });
  },
};

const keysStep: ProvisionStep = {
  key: 'keys',
  title: 'Read the storefront key',
  description: 'Fetch the publishable API key the storefront sends with every request.',
  async run({ store, databaseUrl }) {
    const key = await readPublishableKey(databaseUrl, store.database_ca_cert);
    if (!key)
      return failed(
        'No publishable API key was found in the database. The starting data may not have been seeded.',
      );
    return done(`Key ${key.slice(0, 10)}… found.`, { publishable_key: key });
  },
};

/** Time one tick may spend uploading files to Vercel before reporting progress. */
const UPLOAD_BUDGET_MS = 35_000;

const storefrontStep: ProvisionStep = {
  key: 'storefront',
  title: 'Deploy the storefront',
  description: "Deploy the shop's frontend release on Vercel, connected to this store's backend.",
  async run({ store, data }) {
    if (!vercel.vercelConfigured()) {
      return failed(
        'Storefront deployment is not set up yet: the builder needs VERCEL_TOKEN. Add it, then press Retry.',
      );
    }
    let release: ReleaseRow | null = null;
    if (store.storefront_release_id) {
      try {
        release = await usableRelease(store.storefront_release_id, 'storefront', {
          theme: store.theme,
        });
      } catch (error) {
        if (error instanceof ReleaseError) return failed(error.message);
        throw error;
      }
    }
    // A standalone frontend is deployed from its own root; the older all-themes archive
    // and Git deploys need the theme's folder inside the monorepo.
    const standalone = release?.info?.layout === 'standalone';
    const theme = standalone ? null : getStoreTheme(store.theme);
    if (!standalone && !theme) return failed(`Unknown theme "${store.theme}".`);
    const rootDirectory = standalone ? null : theme!.appDirectory;
    if (!store.backend_url || !store.publishable_key)
      return failed('The backend URL or storefront key is missing; run the earlier steps again.');
    if (!store.storefront_release_id && !vercel.gitDeploysConfigured()) {
      return failed(
        'This shop has no storefront release and Git deploys are not set up. Choose a storefront release on the Versions tab.',
      );
    }

    if (!data.deployment) {
      const project = await vercel.ensureProject({
        name: resourceNames(store.slug).vercelProject,
        rootDirectory,
        functionRegion: vercelRegionFor(store.region),
      });
      const patch = { vercel_project_id: project.id };

      // Image settings left out of this deploy because they did not load; carried to the end.
      let dropped = (data.dropped as string[] | undefined) ?? [];
      if (!data.phase) {
        // The shop's public address: the owner's domain when there is one, else the free Vercel address.
        const publicUrl = store.custom_domain
          ? `https://${store.custom_domain}`
          : `https://${project.name}.vercel.app`;
        // Images that do not load are left out, so the theme's default shows instead of a broken image.
        const settings = await deployableOverrides(store, publicUrl);
        dropped = settings.dropped;
        await vercel.setProjectEnv(project.id, [
          ...(await storefrontOwnEnv(store.id)),
          { key: 'MEDUSA_BACKEND_URL', value: store.backend_url },
          // Browsers call the storefront's own /api proxy, which forwards to the backend.
          { key: 'NEXT_PUBLIC_MEDUSA_BACKEND_URL', value: '/api' },
          { key: 'NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY', value: store.publishable_key },
          { key: 'NEXT_PUBLIC_STORE_CONFIG_OVERRIDES', value: JSON.stringify(settings.overrides) },
        ]);
      }

      if (!store.storefront_release_id) {
        const deployment = await vercel.createDeployment(project);
        return running(
          'Building the storefront on Vercel from Git. This takes a few minutes.',
          { deployment: deployment.id, dropped },
          patch,
        );
      }

      if (!release) return failed('The frontend release is missing.');
      const files = (await releaseFiles(release)).map((file) => ({
        path: file.path,
        data: file.data,
        sha: file.sha,
      }));
      const result = await vercel.createFileDeployment(project, files, { rootDirectory });
      if ('missing' in result) {
        const missing = new Set(result.missing);
        const left = await vercel.uploadFiles(
          files.filter((file) => missing.has(file.sha)),
          UPLOAD_BUDGET_MS,
        );
        return running(
          left > 0
            ? `Uploading release ${release.version} to Vercel: ${left} of ${missing.size} files to go.`
            : `Uploaded release ${release.version} to Vercel; starting the build.`,
          { phase: 'uploading', dropped },
          patch,
        );
      }
      return running(
        `Building release ${release.version} on Vercel. This takes a few minutes.`,
        { deployment: result.deployment.id, dropped },
        patch,
      );
    }

    const deployment = await vercel.getDeployment(data.deployment as string);
    if (deployment.readyState === 'READY') {
      const url = `https://${deployment.alias?.[0] ?? deployment.url}`;
      const dropped = (data.dropped as string[] | undefined) ?? [];
      const note = dropped.length
        ? ` The ${dropped.join(' and ')} did not load, so the theme's default is shown; fix the URL on the Settings tab and redeploy.`
        : '';
      return done(`Live at ${url}.${note}`, { storefront_url: url });
    }
    if (deployment.readyState === 'BLOCKED') {
      return failed(
        `Vercel is holding the storefront deployment back (it may need approval in the Vercel dashboard). ${deployment.inspectorUrl ?? ''}`.trim(),
      );
    }
    if (deployment.readyState === 'ERROR' || deployment.readyState === 'CANCELED') {
      return failed(
        `The storefront build failed${deployment.errorMessage ? `: ${deployment.errorMessage}` : '.'} ${deployment.inspectorUrl ?? ''}`.trim(),
      );
    }
    return running('Building the storefront on Vercel. This takes a few minutes.', data);
  },
};

const domainStep: ProvisionStep = {
  key: 'domain',
  title: "Attach the customer's domain",
  description:
    "Add the shop owner's domain to the storefront and work out the DNS records they need to create.",
  async run({ store }) {
    if (!store.custom_domain)
      return done(
        'No domain was entered. The shop uses its free address; a domain can be attached later from this page.',
      );
    if (!store.vercel_project_id)
      return failed('The storefront project is missing. Run the storefront step again.');
    const domain = await vercel.addDomain(store.vercel_project_id, store.custom_domain);
    // The domain starts working once the owner has created the DNS records, which can
    // take days, so setup does not wait for it.
    return done(
      `${store.custom_domain} is attached${domain.verified ? '' : ', pending proof of ownership'}. Send the shop owner the DNS records shown under "Domain".`,
    );
  },
};

const corsStep: ProvisionStep = {
  key: 'connect',
  title: 'Connect storefront and backend',
  description: 'Tell the backend which addresses its storefront and admin are served from.',
  async run({ store, data }) {
    if (!data.operation) {
      const service = await runtime.getService(store.region, resourceNames(store.slug).service);
      if (!service) return failed('The backend container was not found on this server.');
      // A redeploy usually changes nothing here; skip the needless backend restart.
      const wanted = corsEnv(store);
      const current = service.template.containers[0]?.env ?? [];
      const upToDate = Object.entries(wanted).every(([name, value]) =>
        current.some((entry) => entry.name === name && 'value' in entry && entry.value === value),
      );
      if (upToDate)
        return done('The backend already accepts requests from the storefront and the admin.');
      const operation = await runtime.updateServiceEnv(service, wanted);
      return running('Updating the backend.', { operation: operation.name });
    }
    const operation = await runtime.getOperation(data.operation as string);
    if (!operation.done) return running('Updating the backend.', data);
    if (operation.error)
      return failed(`The backend could not be updated: ${operation.error.message}`);
    return done('The backend accepts requests from the storefront and the admin.');
  },
};

export const PROVISION_STEPS: ProvisionStep[] = [
  databaseStep,
  secretsStep,
  migrateStep,
  adminStep,
  catalogStep,
  backendStep,
  keysStep,
  storefrontStep,
  domainStep,
  corsStep,
];

export function getProvisionStep(key: string): ProvisionStep | undefined {
  return PROVISION_STEPS.find((step) => step.key === key);
}
