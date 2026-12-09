import { randomUUID } from 'node:crypto';
import { normalizeProject, readArchive, sha1, writeTarGz, type ArchiveFile } from './archive';
import { query } from './db';
import * as runtime from './provision/runtime';
import { server } from './settings';
import { STORE_THEMES } from './themes';

/**
 * Releases: code a developer uploaded to the builder. Shops run a chosen release
 * instead of whatever a Git branch holds, so a shop only changes when the team deploys
 * another release to it.
 *
 * - A backend release is built into a container image on this server (docker build).
 * - A frontend (storefront) release is kept as an archive and sent to Vercel as files.
 *
 * Two layouts are understood: a standalone project (one theme's frontend, or one
 * backend, as exported to the store-themes folders), and the original monorepo archive
 * holding every theme, which older shops may still run.
 */

export type ReleaseKind = 'backend' | 'storefront';
export type ReleaseStatus = 'uploading' | 'building' | 'ready' | 'failed';

export interface ReleaseRow {
  id: string;
  kind: ReleaseKind;
  version: string;
  notes: string | null;
  object_name: string;
  size_bytes: string | null;
  status: ReleaseStatus;
  detail: string | null;
  image: string | null;
  build_id: string | null;
  info: {
    files?: number;
    layout?: 'standalone' | 'monorepo';
    /** Monorepo frontends: the themes the archive contains. */
    themes?: string[];
    /** Standalone projects: the package.json name and description. */
    app?: { name: string; description?: string };
  };
  created_by: string | null;
  created_at: Date;
}

export interface ReleaseView {
  id: string;
  kind: ReleaseKind;
  version: string;
  notes: string | null;
  status: ReleaseStatus;
  detail: string | null;
  sizeBytes: number | null;
  image: string | null;
  logsUrl: string | null;
  themes: string[];
  layout: 'standalone' | 'monorepo';
  /** For standalone releases: the project's package name (e.g. electro-frontend). */
  appName: string | null;
  appDescription: string | null;
  files: number | null;
  createdBy: string | null;
  createdAt: string;
  /** How many shops run this release. */
  usedBy: number;
}

/** The request made sense but cannot be done in the release's current state. */
export class ReleaseError extends Error {}

const ARCHIVE_TYPES = { 'tar.gz': 'application/gzip', zip: 'application/zip' } as const;
export type ArchiveFormat = keyof typeof ARCHIVE_TYPES;

const buildLogsUrl = (releaseId: string) => `/api/releases/${releaseId}/logs`;

type ReleaseListRow = ReleaseRow & { created_by_email: string | null; used_by: string };

function toView(row: ReleaseListRow): ReleaseView {
  return {
    id: row.id,
    kind: row.kind,
    version: row.version,
    notes: row.notes,
    status: row.status,
    detail: row.detail,
    sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
    image: row.image,
    logsUrl: row.build_id ? buildLogsUrl(row.id) : null,
    themes: row.info?.themes ?? [],
    layout: row.info?.layout ?? 'monorepo',
    appName: row.info?.app?.name ?? null,
    appDescription: row.info?.app?.description ?? null,
    files: row.info?.files ?? null,
    createdBy: row.created_by_email,
    createdAt: row.created_at.toISOString(),
    usedBy: Number(row.used_by),
  };
}

const LIST_SQL = `
  select r.*, u.email as created_by_email,
         (select count(*) from builder_stores s
           where s.backend_release_id = r.id or s.storefront_release_id = r.id) as used_by
    from builder_releases r left join builder_users u on u.id = r.created_by`;

export async function listReleases(kind?: ReleaseKind): Promise<ReleaseView[]> {
  const rows = kind
    ? await query<ReleaseListRow>(`${LIST_SQL} where r.kind = $1 order by r.created_at desc`, [
        kind,
      ])
    : await query<ReleaseListRow>(`${LIST_SQL} order by r.created_at desc`);
  return rows.map(toView);
}

export async function findRelease(id: string): Promise<ReleaseRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const rows = await query<ReleaseRow>('select * from builder_releases where id = $1', [id]);
  return rows[0] ?? null;
}

export async function loadReleaseView(id: string): Promise<ReleaseView | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const rows = await query<ReleaseListRow>(`${LIST_SQL} where r.id = $1`, [id]);
  return rows[0] ? toView(rows[0]) : null;
}

async function updateRelease(
  id: string,
  patch: Partial<
    Pick<ReleaseRow, 'status' | 'detail' | 'image' | 'build_id' | 'info' | 'size_bytes'>
  >,
) {
  const entries = Object.entries(patch);
  if (entries.length === 0) return;
  const sets = entries.map(([column], index) => `${column} = $${index + 2}`).join(', ');
  await query(`update builder_releases set ${sets} where id = $1`, [
    id,
    ...entries.map(([column, value]) => (column === 'info' ? JSON.stringify(value) : value)),
  ]);
}

/**
 * Registers a release and opens an upload for its archive. The browser sends the file
 * to the builder's upload address (stored on this server), then calls `completeRelease`.
 */
export async function createRelease(input: {
  kind: ReleaseKind;
  version: string;
  notes: string | null;
  size: number;
  format: ArchiveFormat;
  createdBy: string;
}): Promise<{ release: ReleaseView; uploadUrl: string }> {
  const id = randomUUID();
  // The upload as sent; once checked, a cleaned .tar.gz replaces it.
  const objectName = `builder-releases/${input.kind}/${id}.upload.${input.format}`;
  await query(
    `insert into builder_releases (id, kind, version, notes, object_name, size_bytes, created_by)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [id, input.kind, input.version, input.notes, objectName, input.size, input.createdBy],
  );
  return { release: (await loadReleaseView(id))!, uploadUrl: `/api/releases/${id}/upload` };
}

/** Largest archive accepted; a project without node_modules is a few megabytes. */
export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

/** Stores the archive the browser sends for a release that is waiting for it. */
export async function receiveUpload(
  id: string,
  body: ReadableStream<Uint8Array>,
): Promise<void> {
  const release = await findRelease(id);
  if (!release) throw new ReleaseError('Release not found.');
  if (release.status !== 'uploading') throw new ReleaseError('This release has been uploaded already.');
  const announced = Number(release.size_bytes ?? MAX_UPLOAD_BYTES);
  await runtime.receiveObject(release.object_name, body, Math.min(announced, MAX_UPLOAD_BYTES));
}

// Archives are read again for every storefront deploy; keep the last few in memory.
const archiveCache = new Map<string, Array<ArchiveFile & { sha: string }>>();

/** The release's files with their SHA-1, as Vercel needs them. */
export async function releaseFiles(
  release: ReleaseRow,
): Promise<Array<ArchiveFile & { sha: string }>> {
  const cached = archiveCache.get(release.id);
  if (cached) return cached;
  const files = readArchive(
    await runtime.downloadObject(release.object_name),
  ).map((file) => ({ ...file, sha: sha1(file.data) }));
  archiveCache.set(release.id, files);
  while (archiveCache.size > 3) archiveCache.delete(archiveCache.keys().next().value!);
  return files;
}

const LOCKFILES = ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb'];
const MONOREPO_BACKEND_DOCKERFILE = 'apps/backend/Dockerfile';

function packageJson(files: ArchiveFile[], path: string): Record<string, unknown> | null {
  const file = files.find((entry) => entry.path === path);
  if (!file) return null;
  try {
    return JSON.parse(file.data.toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Works out what was uploaded, or why it cannot be used. */
function inspect(
  kind: ReleaseKind,
  files: ArchiveFile[],
): { info: ReleaseRow['info']; dockerfile?: string; detail: string } | { error: string } {
  const paths = new Set(files.map((file) => file.path));
  const root = packageJson(files, 'package.json');

  // The original monorepo archive (every theme, or the backend inside apps/).
  const monorepoThemes = STORE_THEMES.filter((theme) =>
    paths.has(`${theme.appDirectory}/package.json`),
  );
  if (
    kind === 'storefront' &&
    monorepoThemes.length > 0 &&
    !(root?.dependencies as Record<string, string> | undefined)?.next
  ) {
    return {
      info: {
        files: files.length,
        layout: 'monorepo',
        themes: monorepoThemes.map((theme) => theme.id),
      },
      detail: `${files.length} files, all-themes archive: ${monorepoThemes.map((theme) => theme.name).join(', ')}.`,
    };
  }
  if (kind === 'backend' && !paths.has('Dockerfile') && paths.has(MONOREPO_BACKEND_DOCKERFILE)) {
    return {
      info: { files: files.length, layout: 'monorepo' },
      dockerfile: MONOREPO_BACKEND_DOCKERFILE,
      detail:
        'Building the backend image (from the monorepo archive) on this server. This takes a few minutes.',
    };
  }

  if (!root)
    return {
      error:
        'There is no package.json at the top of the archive. Upload a frontend or backend folder (pack it with pack.mjs, or zip the folder).',
    };
  const name = typeof root.name === 'string' && root.name ? root.name : 'unnamed';
  const description = typeof root.description === 'string' ? root.description : undefined;
  if (!LOCKFILES.some((lockfile) => paths.has(lockfile))) {
    return {
      error:
        'The project has no lockfile (pnpm-lock.yaml). Run `pnpm install` in the folder before packing, so the build installs exactly what you tested.',
    };
  }
  const app = { name, ...(description ? { description } : {}) };

  if (kind === 'storefront') {
    const deps = {
      ...(root.dependencies as object),
      ...(root.devDependencies as object),
    } as Record<string, string>;
    if (!deps.next) {
      return {
        error: `"${name}" is not a Next.js project (no "next" dependency in package.json). Is this the backend? Upload it as a backend release.`,
      };
    }
    return {
      info: { files: files.length, layout: 'standalone', app },
      detail: `${files.length} files. Frontend “${name}”, Next.js ${deps.next}.`,
    };
  }
  if (!paths.has('Dockerfile')) {
    return {
      error: `"${name}" has no Dockerfile at the top, so there is nothing to build. Upload a backend folder from store-themes.`,
    };
  }
  return {
    info: { files: files.length, layout: 'standalone', app },
    dockerfile: 'Dockerfile',
    detail: `Building the image for “${name}” on this server. This takes a few minutes.`,
  };
}

/**
 * Called once the browser has finished uploading: reads the archive (zip or tar.gz),
 * drops what does not belong in a build (node_modules, build output, .env files, the
 * folder name a zip wraps everything in), stores that cleaned copy, then starts the
 * image build (backend) or marks the release ready (frontend).
 */
export async function completeRelease(id: string): Promise<ReleaseView> {
  const release = await findRelease(id);
  if (!release) throw new ReleaseError('Release not found.');
  if (release.status !== 'uploading') return (await loadReleaseView(id))!;

  const object = await runtime.getObjectInfo(release.object_name);
  if (!object) throw new ReleaseError('The upload has not finished. Upload the file again.');
  const fail = async (detail: string) => {
    await updateRelease(id, { status: 'failed', detail, size_bytes: String(object.size) });
    return (await loadReleaseView(id))!;
  };

  let files: ArchiveFile[];
  try {
    files = normalizeProject(
      readArchive(await runtime.downloadObject(release.object_name)),
    );
  } catch (error) {
    return fail((error as Error).message);
  }
  const found = inspect(release.kind, files);
  if ('error' in found) return fail(found.error);
  // One version name per project: electro-frontend 1.0.0 and atelier-frontend 1.0.0 are different releases.
  const duplicate = await query(
    `select 1 from builder_releases where id <> $1 and kind = $2 and version = $3 and status <> 'failed'
        and coalesce(info->'app'->>'name', '') = $4 limit 1`,
    [id, release.kind, release.version, found.info.app?.name ?? ''],
  );
  if (duplicate.length > 0) {
    return fail(
      `${found.info.app?.name ?? 'This project'} ${release.version} exists already. Upload it with another version.`,
    );
  }

  const cleanName = `builder-releases/${release.kind}/${id}.tar.gz`;
  await runtime.uploadObject(cleanName, writeTarGz(files));
  if (cleanName !== release.object_name)
    await runtime.deleteObject(release.object_name).catch(() => false);
  await query('update builder_releases set object_name = $2 where id = $1', [id, cleanName]);
  archiveCache.set(
    id,
    files.map((file) => ({ ...file, sha: sha1(file.data) })),
  );

  if (release.kind === 'storefront') {
    await updateRelease(id, {
      status: 'ready',
      size_bytes: String(object.size),
      info: found.info,
      detail: found.detail,
    });
    return (await loadReleaseView(id))!;
  }

  const buildId = await runtime.startImageBuild({
    object: cleanName,
    dockerfile: found.dockerfile!,
    image: `${server.imageRepository()}:release-${id.slice(0, 8)}`,
  });
  await updateRelease(id, {
    status: 'building',
    build_id: buildId,
    size_bytes: String(object.size),
    info: found.info,
    detail: found.detail,
  });
  return (await loadReleaseView(id))!;
}

const FAILED_BUILD = new Set(['FAILURE', 'INTERNAL_ERROR', 'TIMEOUT', 'CANCELLED', 'EXPIRED']);

/** Checks on a backend image build; the releases page calls this while one is running. */
export async function refreshRelease(id: string): Promise<ReleaseView | null> {
  const release = await findRelease(id);
  if (!release) return null;
  if (release.status === 'building' && release.build_id) {
    const build = await runtime.getBuild(release.build_id);
    if (build.status === 'SUCCESS') {
      // Each release gets its own tag, which never moves to other code.
      const built = build.results?.images?.[0]?.name;
      const minutes =
        build.startTime && build.finishTime
          ? Math.max(
              1,
              Math.round((Date.parse(build.finishTime) - Date.parse(build.startTime)) / 60_000),
            )
          : null;
      await updateRelease(id, {
        status: 'ready',
        image: built ?? `${server.imageRepository()}:release-${id.slice(0, 8)}`,
        detail: `Image built${minutes ? ` in ${minutes} min` : ''}.`,
      });
    } else if (build.status && FAILED_BUILD.has(build.status)) {
      await updateRelease(id, {
        status: 'failed',
        detail: `The image build ended with ${build.status}${build.failureInfo?.detail ? `: ${build.failureInfo.detail}` : '.'}`,
      });
    }
  }
  return loadReleaseView(id);
}

/** Removes a release no shop runs, with its archive and its image. */
export async function deleteRelease(id: string): Promise<void> {
  const release = await findRelease(id);
  if (!release) return;
  const used = await query<{ count: string }>(
    'select count(*) from builder_stores where backend_release_id = $1 or storefront_release_id = $1',
    [id],
  );
  if (Number(used[0].count) > 0)
    throw new ReleaseError('Shops still run this release. Move them to another release first.');
  await runtime.deleteObject(release.object_name).catch(() => false);
  if (release.image) await runtime.deleteImage(release.image);
  archiveCache.delete(id);
  await query('delete from builder_releases where id = $1', [id]);
}

/**
 * A release of the given kind that can be used, or an error explaining why not.
 * `allowBuilding` accepts a backend release whose image is still being built (setup
 * waits for it); `theme` checks an all-themes frontend archive contains that theme.
 */
export async function usableRelease(
  id: string,
  kind: ReleaseKind,
  options: { theme?: string; allowBuilding?: boolean } = {},
): Promise<ReleaseRow> {
  const release = await findRelease(id);
  const label = kind === 'storefront' ? 'frontend' : kind;
  if (!release || release.kind !== kind)
    throw new ReleaseError(`That ${label} release no longer exists.`);
  const acceptable =
    release.status === 'ready' || (options.allowBuilding && release.status === 'building');
  if (!acceptable)
    throw new ReleaseError(
      `The ${label} release "${release.version}" is not ready (${release.status}).`,
    );
  if (
    kind === 'storefront' &&
    options.theme &&
    release.info?.layout !== 'standalone' &&
    !(release.info?.themes ?? []).includes(options.theme)
  ) {
    throw new ReleaseError(
      `The frontend release "${release.version}" does not contain the ${options.theme} theme.`,
    );
  }
  return release;
}
