import { notFound } from 'next/navigation';
import { VersionsPanel, type UploadDefaults } from '@/components/versions-panel';
import { requireUser } from '@/lib/auth';
import { listReleases, type ReleaseKind, type ReleaseView } from '@/lib/releases';
import { server, vercelSettings } from '@/lib/settings';
import { findStore } from '@/lib/stores';
import { getStoreTheme } from '@/lib/themes';
import { nextVersion } from '@/lib/upload-release';

export const metadata = { title: 'Versions · Store Builder' };

export default async function VersionsPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const { id } = await params;
  const store = await findStore(id);
  if (!store) notFound();

  const all = await listReleases();
  const running: Record<ReleaseKind, string | null> = {
    backend: store.backend_release_id,
    storefront: store.storefront_release_id,
  };
  // What can be deployed, plus what the shop is set to even if that release failed to
  // build, so the list never shows a different release than the one recorded.
  const offered = (kind: ReleaseKind, usable: (release: ReleaseView) => boolean) =>
    all.filter(
      (release) => release.kind === kind && (release.id === running[kind] || usable(release)),
    );

  // An upload made on this tab starts as the next version of the project the shop runs,
  // and the hint names the command that packs this shop's theme in the store-themes folder.
  const theme = getStoreTheme(store.theme);
  const uploadDefaults = (kind: ReleaseKind): UploadDefaults => {
    const current = all.find((release) => release.id === running[kind]);
    return {
      version: current ? nextVersion(all, kind, current.appName) : undefined,
      packCommand: theme
        ? `node pack.mjs ${theme.id} ${kind === 'backend' ? 'backend' : 'frontend'}`
        : undefined,
    };
  };

  return (
    <VersionsPanel
      storeId={store.id}
      backendReleaseId={store.backend_release_id}
      storefrontReleaseId={store.storefront_release_id}
      backendReleases={offered(
        'backend',
        (release) => release.status === 'ready' || release.status === 'building',
      )}
      storefrontReleases={offered(
        'storefront',
        (release) =>
          release.status === 'ready' &&
          (release.layout === 'standalone' || release.themes.includes(store.theme)),
      )}
      gitBranch={vercelSettings.repo() ? vercelSettings.branch() : null}
      referenceService={server.image() ?? 'BACKEND_IMAGE not set'}
      busy={store.status === 'provisioning' || store.status === 'deleting'}
      uploads={{ backend: uploadDefaults('backend'), storefront: uploadDefaults('storefront') }}
    />
  );
}
