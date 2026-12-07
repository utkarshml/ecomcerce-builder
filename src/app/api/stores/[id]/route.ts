import { fail, handleAsUser, ok } from '@/lib/api';
import { loadStoreView } from '@/lib/stores';

export function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await loadStoreView(id);
    return store ? ok(store) : fail('Store not found.', 404);
  });
}
