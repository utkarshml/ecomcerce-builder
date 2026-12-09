import { ReleasesManager } from '@/components/releases-manager';
import { requireUser } from '@/lib/auth';
import { listReleases } from '@/lib/releases';

export const metadata = { title: 'Releases · Store Builder' };

export default async function ReleasesPage() {
  await requireUser();
  return (
    <div>
      <h1 className="text-2xl font-semibold">Releases</h1>
      <p className="mt-1 mb-6 text-sm leading-6 text-zinc-500">
        Code the team has uploaded. Backend releases are built into container images on this
        server; frontend releases are deployed to Vercel. Each shop runs the releases chosen for it.
      </p>
      <ReleasesManager initial={await listReleases()} />
    </div>
  );
}
