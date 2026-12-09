import { fail, handleAsUser, ok } from '@/lib/api';
import { completeRelease, ReleaseError } from '@/lib/releases';

/** Checks the uploaded archive, then starts the image build (backend) or marks it ready (frontend). */
export function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    try {
      return ok(await completeRelease(id));
    } catch (error) {
      if (error instanceof ReleaseError) return fail(error.message, 409);
      throw error;
    }
  });
}
