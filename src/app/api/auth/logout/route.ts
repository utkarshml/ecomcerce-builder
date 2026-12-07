import { handle, ok } from '@/lib/api';
import { endSession } from '@/lib/auth';

export function POST() {
  return handle(async () => {
    await endSession();
    return ok({ signedOut: true });
  });
}
