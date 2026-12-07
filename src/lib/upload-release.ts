import { api } from './client';
import type { ReleaseKind, ReleaseView } from './releases';

/**
 * Browser side of a release upload: register it, send the file straight to Cloud
 * Storage (no size limit from the builder), then let the builder check it. Used by the
 * Releases page, the Code step of the create-shop wizard, and a shop's Versions tab.
 */

const CONTENT_TYPES = { zip: 'application/zip', 'tar.gz': 'application/gzip' } as const;

export const archiveFormat = (file: File): keyof typeof CONTENT_TYPES =>
  /\.zip$/i.test(file.name) ? 'zip' : 'tar.gz';

/** Suggests a version from an archive name such as electro-frontend-20261206-1715.tar.gz. */
export const versionFromFile = (name: string) =>
  name
    .replace(/\.(tar\.gz|tgz|zip)$/i, '')
    .replace(/^release-/, '')
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .slice(0, 40);

/** Guesses frontend or backend from the file name; null when it cannot tell. */
export const kindFromFile = (name: string): ReleaseKind | null =>
  /backend/i.test(name) ? 'backend' : /frontend|storefront/i.test(name) ? 'storefront' : null;

function putFile(
  url: string,
  file: File,
  contentType: string,
  onProgress: (fraction: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', url);
    request.setRequestHeader('content-type', contentType);
    request.upload.onprogress = (event) =>
      event.lengthComputable && onProgress(event.loaded / event.total);
    request.onload = () =>
      request.status >= 200 && request.status < 300
        ? resolve()
        : reject(new Error(`The upload failed (${request.status}).`));
    request.onerror = () =>
      reject(new Error('The upload failed. Check the connection and try again.'));
    request.send(file);
  });
}

export async function uploadRelease(input: {
  kind: ReleaseKind;
  version: string;
  notes?: string;
  file: File;
  onProgress?: (message: string) => void;
}): Promise<ReleaseView> {
  const format = archiveFormat(input.file);
  const report = input.onProgress ?? (() => undefined);
  report('Starting the upload…');
  const created = await api<{ release: ReleaseView; uploadUrl: string }>('/api/releases', {
    body: {
      kind: input.kind,
      version: input.version.trim(),
      notes: input.notes?.trim() || undefined,
      size: input.file.size,
      format,
    },
  });
  await putFile(created.uploadUrl, input.file, CONTENT_TYPES[format], (fraction) =>
    report(`Uploading: ${Math.round(fraction * 100)}%`),
  );
  report('Checking the code…');
  const release = await api<ReleaseView>(`/api/releases/${created.release.id}/complete`, {
    method: 'POST',
  });
  if (release.status === 'failed')
    throw new Error(release.detail ?? 'The upload was not accepted.');
  return release;
}

const STATUS_NOTES: Partial<Record<ReleaseView['status'], string>> = {
  building: ' — building…',
  failed: ' — failed',
  uploading: ' — upload not finished',
};

/** How a release is named in lists: the project and the version. */
export const releaseLabel = (release: ReleaseView) =>
  `${release.appName ? `${release.appName} · ` : release.layout === 'monorepo' ? 'all themes · ' : ''}${release.version} (${release.createdAt.slice(0, 10)})${
    STATUS_NOTES[release.status] ?? ''
  }${release.notes ? ` — ${release.notes.slice(0, 50)}` : ''}`;

/**
 * The next free patch version of a project, e.g. 1.0.1 when 1.0.0 is its newest release.
 * Undefined when the project has no release numbered like that; the upload form then
 * takes the version from the file name. Failed uploads do not hold on to their version.
 */
export function nextVersion(
  releases: ReleaseView[],
  kind: ReleaseKind,
  appName: string | null,
): string | undefined {
  const newest = releases
    .filter(
      (release) =>
        release.kind === kind && release.status !== 'failed' && release.appName === appName,
    )
    .map((release) => /^(\d+)\.(\d+)\.(\d+)$/.exec(release.version)?.slice(1).map(Number))
    .filter((parts): parts is number[] => parts !== undefined)
    .sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2])[0];
  return newest ? `${newest[0]}.${newest[1]}.${newest[2] + 1}` : undefined;
}
