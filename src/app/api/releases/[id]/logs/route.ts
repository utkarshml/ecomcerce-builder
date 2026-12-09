import { fail, handleAsUser } from '@/lib/api';
import { buildLog } from '@/lib/provision/runtime';
import { findRelease } from '@/lib/releases';

/** The output of a backend release's image build, as plain text. */
export function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const release = await findRelease(id);
    if (!release?.build_id) return fail('This release has no build.', 404);
    return new Response(await buildLog(release.build_id), {
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    });
  });
}
