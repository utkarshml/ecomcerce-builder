import { fail, handleAsUser, ok } from '@/lib/api';
import { deleteRelease, refreshRelease, ReleaseError } from '@/lib/releases';

/** The release, with a running image build checked on first. */
export function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const release = await refreshRelease(id);
    return release ? ok(release) : fail('Release not found.', 404);
  });
}

export function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    try {
      await deleteRelease(id);
      return ok({ deleted: true });
    } catch (error) {
      if (error instanceof ReleaseError) return fail(error.message, 409);
      throw error;
    }
  });
}
