import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { StoreWizard } from '@/components/store-wizard';
import { requireUser } from '@/lib/auth';
import { listDatabaseServers } from '@/lib/database-servers';
import { PROVISION_STEPS } from '@/lib/provision/steps';
import { BACKEND_REGIONS, isBackendRegion } from '@/lib/regions';
import { listReleases } from '@/lib/releases';
import { server } from '@/lib/settings';

export const metadata = { title: 'Create store · Store Builder' };

export default async function NewStorePage() {
  await requireUser();
  const preferredRegion = server.defaultRegion();
  const releases = await listReleases();

  return (
    <div>
      <Link
        href="/stores"
        className="inline-flex items-center gap-1.5 text-sm text-zinc-500 hover:text-zinc-900"
      >
        <ArrowLeft className="size-4" aria-hidden />
        All stores
      </Link>
      <h1 className="mt-3 mb-6 text-2xl font-semibold">Create a store</h1>
      <StoreWizard
        regions={BACKEND_REGIONS.map((region) => ({ ...region }))}
        defaultRegion={isBackendRegion(preferredRegion) ? preferredRegion : BACKEND_REGIONS[0].id}
        servers={await listDatabaseServers()}
        setupSteps={PROVISION_STEPS.map((step) => step.description)}
        // New shops use standalone frontends (one theme each); the older all-themes archive stays for existing shops.
        frontendReleases={releases.filter(
          (release) =>
            release.kind === 'storefront' &&
            release.status === 'ready' &&
            release.layout === 'standalone',
        )}
        backendReleases={releases.filter(
          (release) =>
            release.kind === 'backend' &&
            (release.status === 'ready' || release.status === 'building'),
        )}
        referenceService={server.image() ?? 'BACKEND_IMAGE not set'}
      />
    </div>
  );
}
