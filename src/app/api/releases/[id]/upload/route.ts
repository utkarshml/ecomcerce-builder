import { fail, handleAsUser, ok } from '@/lib/api';
import { receiveUpload, ReleaseError } from '@/lib/releases';

/** Receives a release archive as it streams in and stores it on this server. */
export function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    if (!request.body) return fail('The upload is empty.');
    try {
      await receiveUpload(id, request.body);
      return ok({ received: true });
    } catch (error) {
      if (error instanceof ReleaseError) return fail(error.message, 409);
      throw error;
    }
  });
}
