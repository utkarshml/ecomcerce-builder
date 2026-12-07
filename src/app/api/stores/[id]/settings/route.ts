import { fail, handleAsUser, ok, parseBody } from '@/lib/api';
import {
  brokenImages,
  currentSettings,
  saveSettings,
  storeSettingsSchema,
} from '@/lib/store-settings';
import { findStore } from '@/lib/stores';

export function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    if (!store) return fail('Store not found.', 404);
    return ok(currentSettings(store));
  });
}

/** Saves the shop's settings. They reach the storefront on its next deploy. */
export function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    if (!store) return fail('Store not found.', 404);
    const body = await parseBody(request, storeSettingsSchema);
    if ('response' in body) return body.response;
    await saveSettings(store, body.data);
    const settings = currentSettings((await findStore(id))!);
    // Saved either way; images that do not load are left out at deploy time, so the theme default shows.
    const warnings = (await brokenImages(settings)).map(
      (image) =>
        `${image.label}: ${image.url} does not load (is the bucket public?). Until it does, the storefront shows the theme's default instead.`,
    );
    return ok({ settings, warnings });
  });
}
