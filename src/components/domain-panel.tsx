'use client';

import { Check, LoaderCircle, RefreshCw } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage } from '@/lib/client';
import type { DomainStatus } from '@/lib/provision/domains';
import { Button, Card, Input, Notice, cx } from './ui';

/** Domain options for a deployed storefront: keep the free address, or connect your own domain. */
export function DomainPanel({
  storeId,
  storefrontUrl,
  initialDomain,
}: {
  storeId: string;
  storefrontUrl: string;
  initialDomain: string | null;
}) {
  const [status, setStatus] = useState<DomainStatus | null>(null);
  const [domain, setDomain] = useState(initialDomain ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(request: () => Promise<DomainStatus>) {
    setBusy(true);
    setError(null);
    try {
      setStatus(await request());
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (initialDomain) void load(() => api<DomainStatus>(`/api/stores/${storeId}/domain`));
    // Only on first render: later refreshes are started by the buttons below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function connect(event: FormEvent) {
    event.preventDefault();
    void load(() => api<DomainStatus>(`/api/stores/${storeId}/domain`, { body: { domain } }));
  }

  const active = Boolean(status?.domain && status.verified && status.configured);

  return (
    <Card>
      <h2 className="text-base font-semibold">Domain</h2>
      <p className="mt-1 text-sm leading-6 text-zinc-500">
        The storefront already works at its free address,{' '}
        <span className="font-medium text-zinc-700">
          {storefrontUrl.replace(/^https?:\/\//, '')}
        </span>
        . To put it on the shop owner&apos;s domain, attach the domain here and send them the DNS
        records it lists.
      </p>

      <form onSubmit={connect} className="mt-4 flex flex-wrap items-center gap-3">
        <Input
          value={domain}
          onChange={(event) => setDomain(event.target.value)}
          placeholder="shop.example.com"
          className="max-w-xs font-mono"
          spellCheck={false}
        />
        <Button type="submit" variant="secondary" disabled={busy || !domain.trim()}>
          {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : null}
          {status?.domain ? 'Change domain' : 'Connect domain'}
        </Button>
      </form>

      {error ? (
        <div className="mt-4">
          <Notice tone="error">{error}</Notice>
        </div>
      ) : null}

      {status?.domain ? (
        <div className="mt-5 border-t border-zinc-200 pt-5">
          {active ? (
            <Notice tone="success">
              <span className="inline-flex items-center gap-1.5">
                <Check className="size-4" aria-hidden />
                {status.domain} is connected and serving the storefront.
              </span>
            </Notice>
          ) : (
            <>
              <p className="text-sm leading-6 text-zinc-700">
                Send these records to the shop owner. They add them where they manage DNS for{' '}
                <span className="font-medium">{status.domain}</span> (their domain registrar).
                Changes can take up to an hour to be seen; press “Check again” afterwards.
              </p>
              <div className="mt-3 overflow-x-auto rounded-lg border border-zinc-200">
                <table className="w-full text-left text-sm">
                  <thead className="bg-zinc-50 text-xs text-zinc-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">Type</th>
                      <th className="px-3 py-2 font-medium">Name</th>
                      <th className="px-3 py-2 font-medium">Value</th>
                      <th className="px-3 py-2 font-medium">When</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200">
                    {status.records.map((record) => (
                      <tr key={`${record.type}-${record.name}-${record.value}`}>
                        <td className="px-3 py-2 font-mono text-xs">{record.type}</td>
                        <td className="px-3 py-2 font-mono text-xs">{record.name}</td>
                        <td className="px-3 py-2 font-mono text-xs break-all">{record.value}</td>
                        <td className="px-3 py-2 text-zinc-500">{record.purpose}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-4 flex items-center gap-3">
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void load(() => api<DomainStatus>(`/api/stores/${storeId}/domain`))
                  }
                >
                  <RefreshCw className={cx('size-4', busy && 'animate-spin')} aria-hidden />
                  Check again
                </Button>
                <span className="text-sm text-zinc-500">
                  {status.verified ? 'Ownership confirmed.' : 'Ownership not confirmed yet.'}{' '}
                  {status.configured ? 'DNS points here.' : 'DNS does not point here yet.'}
                </span>
              </div>
            </>
          )}
        </div>
      ) : null}
    </Card>
  );
}
