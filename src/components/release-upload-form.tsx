'use client';

import { LoaderCircle, Upload } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { errorMessage } from '@/lib/client';
import type { ReleaseKind, ReleaseView } from '@/lib/releases';
import { uploadRelease, versionFromFile } from '@/lib/upload-release';
import { Button, Field, Input, Notice } from './ui';

/**
 * Uploads a frontend or backend archive as a new release, inline. Used by the Code step
 * of the create-shop wizard and by a shop's Versions tab ("upload and deploy").
 */
export function ReleaseUploadForm(props: {
  kind: ReleaseKind;
  /** Button text, e.g. "Upload frontend" or "Upload and deploy". */
  actionLabel: string;
  variant?: 'primary' | 'secondary';
  /** Pre-filled version (e.g. the next patch version); otherwise taken from the file name. */
  suggestedVersion?: string;
  hint?: ReactNode;
  disabled?: boolean;
  /** Told when an upload starts and ends, so the page can hold other actions meanwhile. */
  onBusy?: (busy: boolean) => void;
  onUploaded: (release: ReleaseView) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [version, setVersion] = useState(props.suggestedVersion ?? '');
  // Until someone types a version (or one was suggested), it follows the chosen file's name.
  const [versionFixed, setVersionFixed] = useState(Boolean(props.suggestedVersion));
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Changing the key clears the browser's file input after an upload.
  const [inputKey, setInputKey] = useState(0);
  const uploading = progress !== null;
  const disabled = props.disabled || uploading;

  async function upload() {
    if (!file) return;
    setError(null);
    props.onBusy?.(true);
    try {
      const release = await uploadRelease({
        kind: props.kind,
        version,
        file,
        onProgress: setProgress,
      });
      setFile(null);
      setVersion('');
      setVersionFixed(false);
      setInputKey((current) => current + 1);
      props.onUploaded(release);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setProgress(null);
      props.onBusy?.(false);
    }
  }

  return (
    <div className="space-y-3 rounded-lg bg-zinc-50 p-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
        <Field
          label="Archive"
          hint={props.hint ?? 'A .zip of the folder, or the .tar.gz from pack.mjs.'}
        >
          <Input
            key={inputKey}
            type="file"
            accept=".zip,.gz,.tgz,application/zip,application/gzip"
            className="py-1.5"
            disabled={disabled}
            onChange={(event) => {
              const chosen = event.target.files?.[0] ?? null;
              setFile(chosen);
              setError(null);
              if (chosen && !versionFixed) setVersion(versionFromFile(chosen.name));
            }}
          />
        </Field>
        <Field label="Version" hint="Each upload of a project needs a new version.">
          <Input
            value={version}
            onChange={(event) => {
              setVersion(event.target.value);
              setVersionFixed(event.target.value.trim() !== '');
            }}
            placeholder="1.0.0"
            className="font-mono"
            disabled={disabled}
          />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant={props.variant ?? 'primary'}
          onClick={upload}
          disabled={!file || !version.trim() || disabled}
        >
          {uploading ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden />
          ) : (
            <Upload className="size-4" aria-hidden />
          )}
          {props.actionLabel}
        </Button>
        {progress ? <span className="text-sm text-zinc-600">{progress}</span> : null}
      </div>
      {error ? <Notice tone="error">{error}</Notice> : null}
    </div>
  );
}
