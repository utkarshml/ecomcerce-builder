'use client';

import { ExternalLink, LoaderCircle, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage } from '@/lib/client';
import type { ReleaseKind, ReleaseStatus, ReleaseView } from '@/lib/releases';
import { kindFromFile, uploadRelease, versionFromFile } from '@/lib/upload-release';
import { LocalTime } from './local-time';
import { Button, Card, Field, Input, Notice, Select, Textarea, cx } from './ui';

const STATUS_STYLE: Record<ReleaseStatus, string> = {
  uploading: 'bg-zinc-200 text-zinc-700',
  building: 'bg-indigo-100 text-indigo-800',
  ready: 'bg-emerald-100 text-emerald-800',
  failed: 'bg-red-100 text-red-800',
};
const STATUS_LABEL: Record<ReleaseStatus, string> = {
  uploading: 'Upload unfinished',
  building: 'Building',
  ready: 'Ready',
  failed: 'Failed',
};
const GROUPS: Array<{ kind: ReleaseKind; title: string; text: string }> = [
  {
    kind: 'storefront',
    title: 'Frontend releases',
    text: 'Sent to Vercel as files and built there with each shop’s settings.',
  },
  {
    kind: 'backend',
    title: 'Backend releases',
    text: 'Built into a container image; deploying one runs its migrations on the shop’s database.',
  },
];

const formatSize = (bytes: number | null) =>
  bytes === null ? '' : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function ReleasesManager({ initial }: { initial: ReleaseView[] }) {
  const [releases, setReleases] = useState(initial);
  const [kind, setKind] = useState<ReleaseKind>('storefront');
  const [version, setVersion] = useState('');
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const replace = useCallback((release: ReleaseView) => {
    setReleases((current) =>
      [release, ...current.filter((item) => item.id !== release.id)].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      ),
    );
  }, []);

  // Backend images take a few minutes to build; keep checking until they are done.
  const building = releases
    .filter((release) => release.status === 'building')
    .map((release) => release.id)
    .join(',');
  useEffect(() => {
    if (!building) return;
    const timer = setTimeout(async () => {
      for (const id of building.split(',')) {
        try {
          replace(await api<ReleaseView>(`/api/releases/${id}`));
        } catch {
          // try again on the next round
        }
      }
    }, 8000);
    return () => clearTimeout(timer);
  }, [building, releases, replace]);

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!file) return;
    setError(null);
    setNotice(null);
    try {
      const release = await uploadRelease({ kind, version, notes, file, onProgress: setProgress });
      replace(release);
      setNotice(
        release.status === 'building'
          ? `Uploaded. The image for ${release.appName ?? 'the backend'} is being built; shops can use it straight away and wait for the build.`
          : `Uploaded${release.appName ? ` ${release.appName}` : ''} ${release.version}; ready to deploy.`,
      );
      setVersion('');
      setNotes('');
      setFile(null);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setProgress(null);
    }
  }

  async function remove(release: ReleaseView) {
    setRemoving(release.id);
    setError(null);
    try {
      await api(`/api/releases/${release.id}`, { method: 'DELETE' });
      setReleases((current) => current.filter((item) => item.id !== release.id));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRemoving(null);
    }
  }

  const uploading = progress !== null;

  return (
    <div className="space-y-6">
      <Card>
        <h2 className="text-base font-semibold">Upload a release</h2>
        <p className="mt-1 text-sm leading-6 text-zinc-500">
          Each theme in the{' '}
          <code className="rounded bg-zinc-100 px-1 font-mono text-xs">store-themes</code> folder
          has a <span className="font-medium">frontend</span> and a{' '}
          <span className="font-medium">backend</span>, uploaded separately. Pack one with{' '}
          <code className="rounded bg-zinc-100 px-1 font-mono text-xs">
            node pack.mjs electro frontend
          </code>
          , or zip the folder without <code className="font-mono text-xs">node_modules</code>. Check
          it builds first: shops get exactly this code.
        </p>
        <form onSubmit={upload} className="mt-5 space-y-4">
          <Field label="Archive" hint="The .tar.gz made by pack.mjs, or a .zip of the folder.">
            <Input
              type="file"
              accept=".zip,.gz,.tgz,application/zip,application/gzip"
              className="py-1.5"
              disabled={uploading}
              onChange={(event) => {
                const chosen = event.target.files?.[0] ?? null;
                setFile(chosen);
                if (chosen) {
                  setVersion(versionFromFile(chosen.name));
                  setKind(kindFromFile(chosen.name) ?? kind);
                }
              }}
              required
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="This is a">
              <Select
                value={kind}
                onChange={(event) => setKind(event.target.value as ReleaseKind)}
                disabled={uploading}
              >
                <option value="storefront">Frontend (built on Vercel)</option>
                <option value="backend">Backend (built on this server)</option>
              </Select>
            </Field>
            <Field label="Version" hint="A name the team will recognise, e.g. 1.4.0.">
              <Input
                value={version}
                onChange={(event) => setVersion(event.target.value)}
                placeholder="1.4.0"
                className="font-mono"
                required
                disabled={uploading}
              />
            </Field>
          </div>
          <Field label="What changed (optional)">
            <Textarea
              rows={2}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              className="font-sans text-sm"
              placeholder="Fixed checkout totals; new hero section"
              disabled={uploading}
            />
          </Field>
          {error ? <Notice tone="error">{error}</Notice> : null}
          {notice ? <Notice tone="success">{notice}</Notice> : null}
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={uploading || !file || !version.trim()}>
              {uploading ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden />
              ) : (
                <Upload className="size-4" aria-hidden />
              )}
              {uploading ? 'Uploading…' : 'Upload'}
            </Button>
            {progress ? <span className="text-sm text-zinc-600">{progress}</span> : null}
          </div>
        </form>
      </Card>

      {GROUPS.map((group) => {
        const list = releases.filter((release) => release.kind === group.kind);
        return (
          <Card key={group.kind}>
            <h2 className="text-base font-semibold">{group.title}</h2>
            <p className="mt-1 text-sm text-zinc-500">{group.text}</p>
            {list.length === 0 ? (
              <p className="mt-4 text-sm text-zinc-500">None yet.</p>
            ) : (
              <ul className="mt-3 divide-y divide-zinc-200">
                {list.map((release) => (
                  <li key={release.id} className="flex items-start justify-between gap-4 py-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">
                          {release.appName ??
                            (release.layout === 'monorepo' ? 'All themes (monorepo)' : 'Release')}
                        </span>
                        <span className="font-mono text-sm text-zinc-700">{release.version}</span>
                        <span
                          className={cx(
                            'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
                            STATUS_STYLE[release.status],
                          )}
                        >
                          {release.status === 'building' ? (
                            <LoaderCircle className="size-3 animate-spin" aria-hidden />
                          ) : null}
                          {STATUS_LABEL[release.status]}
                        </span>
                        {release.usedBy > 0 ? (
                          <span className="text-xs text-zinc-500">
                            used by {release.usedBy} {release.usedBy === 1 ? 'shop' : 'shops'}
                          </span>
                        ) : null}
                      </div>
                      {release.notes ? (
                        <p className="mt-1 text-sm text-zinc-700">{release.notes}</p>
                      ) : null}
                      <p
                        className={cx(
                          'mt-1 text-sm break-words',
                          release.status === 'failed' ? 'text-red-700' : 'text-zinc-500',
                        )}
                      >
                        {release.detail}
                      </p>
                      <p className="mt-1 text-xs text-zinc-400">
                        <LocalTime iso={release.createdAt} />
                        {release.createdBy ? ` · ${release.createdBy}` : ''}
                        {release.sizeBytes ? ` · ${formatSize(release.sizeBytes)}` : ''}
                        {release.logsUrl ? (
                          <>
                            {' · '}
                            <a
                              href={release.logsUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-indigo-600 hover:underline"
                            >
                              build logs <ExternalLink className="size-3" aria-hidden />
                            </a>
                          </>
                        ) : null}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      onClick={() => remove(release)}
                      disabled={removing !== null || release.usedBy > 0}
                      title={
                        release.usedBy > 0 ? 'Shops still run this release' : 'Delete this release'
                      }
                      className="shrink-0 text-red-700 hover:bg-red-50 hover:text-red-800"
                    >
                      {removing === release.id ? (
                        <LoaderCircle className="size-4 animate-spin" aria-hidden />
                      ) : (
                        <Trash2 className="size-4" aria-hidden />
                      )}
                      Delete
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        );
      })}
    </div>
  );
}
