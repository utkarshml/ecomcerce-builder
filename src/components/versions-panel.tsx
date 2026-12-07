'use client';

import { LoaderCircle, Rocket, Upload, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { api, errorMessage } from '@/lib/client';
import type { ReleaseKind, ReleaseView } from '@/lib/releases';
import { releaseLabel as label } from '@/lib/upload-release';
import { ReleaseUploadForm } from './release-upload-form';
import { Button, Card, Field, Notice, Select } from './ui';

/** What the upload form on this tab starts with, for one kind of code. */
export interface UploadDefaults {
  /** The next free version of the project the shop runs, when it is numbered like 1.0.0. */
  version?: string;
  /** How this shop's code is packed in the store-themes folder, e.g. "node pack.mjs redline frontend". */
  packCommand?: string;
}

interface VersionsPanelProps {
  storeId: string;
  /** Null = the default source. */
  backendReleaseId: string | null;
  storefrontReleaseId: string | null;
  backendReleases: ReleaseView[];
  storefrontReleases: ReleaseView[];
  /** Whether "build from the Git branch" is available for the storefront. */
  gitBranch: string | null;
  referenceService: string;
  busy: boolean;
  uploads: Record<ReleaseKind, UploadDefaults>;
}

/**
 * Picks which backend and frontend release the shop runs, and deploys the change. New
 * code can be uploaded right here: it becomes a release and is deployed to this shop.
 */
export function VersionsPanel(props: VersionsPanelProps) {
  const router = useRouter();
  const [backend, setBackend] = useState(props.backendReleaseId ?? 'default');
  const [storefront, setStorefront] = useState(props.storefrontReleaseId ?? 'default');
  // Releases uploaded on this tab, so they are in the lists without reloading the page.
  const [uploaded, setUploaded] = useState<ReleaseView[]>([]);
  const [uploadOpen, setUploadOpen] = useState<ReleaseKind | null>(null);
  const [uploading, setUploading] = useState(false);
  const [pending, setPending] = useState<ReleaseKind | null>(null);
  const [error, setError] = useState<{ kind: ReleaseKind; message: string } | null>(null);

  async function deploy(kind: ReleaseKind, releaseId: string) {
    setPending(kind);
    setError(null);
    try {
      await api(`/api/stores/${props.storeId}/versions`, {
        body:
          kind === 'backend' ? { backendReleaseId: releaseId } : { storefrontReleaseId: releaseId },
      });
      // The overview follows the deploy step by step.
      router.push(`/stores/${props.storeId}`);
      router.refresh();
    } catch (caught) {
      setError({ kind, message: errorMessage(caught) });
      setPending(null);
    }
  }

  /** An upload made here is a release now: list it, select it, and deploy it to this shop. */
  function deployUpload(kind: ReleaseKind, release: ReleaseView) {
    setUploaded((current) => [release, ...current]);
    (kind === 'backend' ? setBackend : setStorefront)(release.id);
    setUploadOpen(null);
    void deploy(kind, release.id);
  }

  const withUploads = (kind: ReleaseKind, releases: ReleaseView[]) => [
    ...uploaded.filter(
      (release) => release.kind === kind && !releases.some((known) => known.id === release.id),
    ),
    ...releases,
  ];
  const disabled = props.busy || pending !== null || uploading;
  const card = (kind: ReleaseKind) => ({
    kind,
    disabled,
    // The form holds its own controls while it uploads; it only needs to know about the rest.
    uploadDisabled: props.busy || pending !== null,
    pending: pending === kind,
    error: error?.kind === kind ? error.message : null,
    uploadOpen: uploadOpen === kind,
    uploadDefaults: props.uploads[kind],
    onToggleUpload: () => setUploadOpen((current) => (current === kind ? null : kind)),
    onUploading: setUploading,
    onUploaded: (release: ReleaseView) => deployUpload(kind, release),
  });

  return (
    <div className="space-y-6">
      {props.busy ? (
        <Notice tone="info">
          A setup or deploy is running. Versions can be changed once it has finished.
        </Notice>
      ) : null}

      <VersionCard
        {...card('backend')}
        title="Backend version"
        text="Deploying runs the release's migrations on this shop's database, then moves the container to the new code. Data is kept. Takes a few minutes."
        uploadText="The upload is built into a container image on Cloud Build (about 5 minutes), then deployed to this shop: its migrations run first, then the container moves to the new code."
        deployLabel="Deploy backend version"
        value={backend}
        onChange={setBackend}
        canDeploy={backend !== (props.backendReleaseId ?? 'default')}
        onDeploy={() => deploy('backend', backend)}
      >
        <option value="default">Same image as the “{props.referenceService}” service</option>
        {withUploads('backend', props.backendReleases).map((release) => (
          <option key={release.id} value={release.id}>
            {label(release)}
          </option>
        ))}
      </VersionCard>

      <VersionCard
        {...card('storefront')}
        title="Frontend version"
        text="Deploying builds the release on Vercel with this shop's settings and switches the site over when the build succeeds. Choosing a different frontend changes the shop's theme."
        uploadText="The upload is built on Vercel with this shop's settings (a minute or two) and the site switches over when the build succeeds. Until then the current site stays up."
        deployLabel="Deploy frontend version"
        value={storefront}
        onChange={setStorefront}
        canDeploy={
          storefront !== (props.storefrontReleaseId ?? 'default') &&
          (storefront !== 'default' || Boolean(props.gitBranch))
        }
        onDeploy={() => deploy('storefront', storefront)}
      >
        {props.gitBranch || !props.storefrontReleaseId ? (
          <option value="default" disabled={!props.gitBranch}>
            {props.gitBranch
              ? `Build from the Git branch “${props.gitBranch}”`
              : 'No release selected'}
          </option>
        ) : null}
        {withUploads('storefront', props.storefrontReleases).map((release) => (
          <option key={release.id} value={release.id}>
            {label(release)}
          </option>
        ))}
      </VersionCard>

      <p className="text-sm text-zinc-500">
        Code uploaded here is saved as a release. The{' '}
        <Link href="/releases" className="font-medium text-indigo-600 hover:underline">
          Releases
        </Link>{' '}
        page lists every release, and other shops can be moved to it from their own Versions tab.
      </p>
    </div>
  );
}

/** One kind of code: choose an uploaded release, or upload new code and deploy it. */
function VersionCard(props: {
  kind: ReleaseKind;
  title: string;
  text: string;
  uploadText: string;
  deployLabel: string;
  /** The release options. */
  children: ReactNode;
  value: string;
  onChange: (value: string) => void;
  canDeploy: boolean;
  onDeploy: () => void;
  disabled: boolean;
  uploadDisabled: boolean;
  pending: boolean;
  error: string | null;
  uploadOpen: boolean;
  uploadDefaults: UploadDefaults;
  onToggleUpload: () => void;
  onUploading: (uploading: boolean) => void;
  onUploaded: (release: ReleaseView) => void;
}) {
  const { packCommand } = props.uploadDefaults;
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-80">
          <h2 className="text-base font-semibold">{props.title}</h2>
          <p className="mt-1 text-sm leading-6 text-zinc-500">{props.text}</p>
        </div>
        <Button
          variant="secondary"
          onClick={props.onToggleUpload}
          disabled={props.disabled}
          aria-expanded={props.uploadOpen}
        >
          {props.uploadOpen ? (
            <X className="size-4" aria-hidden />
          ) : (
            <Upload className="size-4" aria-hidden />
          )}
          {props.uploadOpen ? 'Cancel upload' : 'Upload new code'}
        </Button>
      </div>

      {props.uploadOpen ? (
        <div className="mt-4 rounded-lg border border-zinc-200 p-4">
          <h3 className="text-sm font-semibold">Upload new code and deploy it</h3>
          <p className="mt-1 mb-3 text-sm leading-6 text-zinc-500">{props.uploadText}</p>
          <ReleaseUploadForm
            kind={props.kind}
            actionLabel="Upload and deploy"
            suggestedVersion={props.uploadDefaults.version}
            hint={
              packCommand ? (
                <>
                  The .tar.gz that <code className="font-mono text-zinc-700">{packCommand}</code>{' '}
                  writes to the store-themes “releases” folder, or a .zip of the folder.
                </>
              ) : undefined
            }
            disabled={props.uploadDisabled}
            onBusy={props.onUploading}
            onUploaded={props.onUploaded}
          />
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <div className="min-w-64 flex-1">
          <Field label="Release">
            <Select
              value={props.value}
              onChange={(event) => props.onChange(event.target.value)}
              disabled={props.disabled}
            >
              {props.children}
            </Select>
          </Field>
        </div>
        <Button onClick={props.onDeploy} disabled={props.disabled || !props.canDeploy}>
          {props.pending ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden />
          ) : (
            <Rocket className="size-4" aria-hidden />
          )}
          {props.deployLabel}
        </Button>
      </div>
      {props.error ? (
        <div className="mt-3">
          <Notice tone="error">{props.error}</Notice>
        </div>
      ) : null}
    </Card>
  );
}
