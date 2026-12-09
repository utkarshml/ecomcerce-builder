'use client';

import { LoaderCircle, RotateCw, Rocket } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorMessage } from '@/lib/client';
import type { EnvTarget, EnvView } from '@/lib/env';
import type { ServicesView } from '@/lib/services';
import { DatabasePanel, type DatabaseInfo } from './database-panel';
import { EnvEditor } from './env-editor';
import { ServicesPanel } from './services-panel';
import { Button, Card, Notice } from './ui';

interface Props {
  storeId: string;
  services: ServicesView;
  env: EnvView;
  database: DatabaseInfo;
  servers: Array<{ id: string; name: string; host: string }>;
  /** Restarting and redeploying need a finished setup and no deploy in progress. */
  canApply: boolean;
}

/** File storage, Redis and environment variables of one shop, plus applying them. */
export function EnvironmentPage({ storeId, services, env, database, servers, canApply }: Props) {
  const router = useRouter();
  const [changed, setChanged] = useState<Record<EnvTarget, boolean>>({
    backend: false,
    storefront: false,
  });
  const [applying, setApplying] = useState<EnvTarget | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function apply(target: EnvTarget) {
    setApplying(target);
    setError(null);
    try {
      await api(`/api/stores/${storeId}/env/apply`, { body: { target } });
      // The overview shows the restart or deploy step by step.
      router.push(`/stores/${storeId}`);
      router.refresh();
    } catch (caught) {
      setError(errorMessage(caught));
      setApplying(null);
    }
  }

  const mark = (target: EnvTarget) => () =>
    setChanged((current) => ({ ...current, [target]: true }));

  return (
    <div className="space-y-6">
      <DatabasePanel storeId={storeId} current={database} servers={servers} canApply={canApply} />
      <ServicesPanel storeId={storeId} initial={services} onSaved={mark('backend')} />
      <EnvEditor storeId={storeId} target="backend" initial={env} onSaved={mark('backend')} />
      <EnvEditor storeId={storeId} target="storefront" initial={env} onSaved={mark('storefront')} />

      <Card>
        <h2 className="text-base font-semibold">Apply changes</h2>
        <p className="mt-1 text-sm leading-6 text-zinc-500">
          Saved changes take effect when the backend restarts or the storefront is deployed again.
          Both keep the shop&apos;s data and selected versions.
        </p>
        {!canApply ? (
          <div className="mt-3">
            <Notice tone="info">Available once setup has finished and no deploy is running.</Notice>
          </div>
        ) : null}
        {error ? (
          <div className="mt-3">
            <Notice tone="error">{error}</Notice>
          </div>
        ) : null}
        <div className="mt-4 flex flex-wrap gap-3">
          <Button
            variant={changed.backend ? 'primary' : 'secondary'}
            onClick={() => apply('backend')}
            disabled={!canApply || applying !== null}
          >
            {applying === 'backend' ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : (
              <RotateCw className="size-4" aria-hidden />
            )}
            Restart backend with these settings
          </Button>
          <Button
            variant={changed.storefront ? 'primary' : 'secondary'}
            onClick={() => apply('storefront')}
            disabled={!canApply || applying !== null}
          >
            {applying === 'storefront' ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : (
              <Rocket className="size-4" aria-hidden />
            )}
            Redeploy storefront
          </Button>
        </div>
      </Card>
    </div>
  );
}
