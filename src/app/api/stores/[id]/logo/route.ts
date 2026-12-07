import { randomBytes } from 'node:crypto';
import { fail, handleAsUser, ok } from '@/lib/api';
import { deleteFile, putPublicFile } from '@/lib/provision/s3';
import { bucketConfig } from '@/lib/services';
import { imageLoads } from '@/lib/store-settings';
import { findStore } from '@/lib/stores';

const IMAGE_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
};
const MAX_BYTES = 2 * 1024 * 1024;

/**
 * Uploads a logo (or another brand image) to the shop's own bucket and returns its
 * public URL, which the settings form then saves. The shop needs file storage first.
 */
export function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    if (!store) return fail('Store not found.', 404);

    const bucket = await bucketConfig(store.id);
    if (!bucket)
      return fail(
        'Connect file storage on the Environment tab first; images are stored in the shop’s bucket.',
        409,
      );

    const form = await request.formData().catch(() => null);
    const file = form?.get('file');
    if (!(file instanceof File)) return fail('Choose an image file.');
    const extension = IMAGE_TYPES[file.type];
    if (!extension) return fail('Use a PNG, JPEG, WebP, SVG or AVIF image.');
    if (file.size > MAX_BYTES) return fail('The image is larger than 2 MB.');

    // A new name per upload: the old URL keeps working until the storefront is redeployed.
    const key = `store-assets/${String(form?.get('purpose') ?? 'logo').replace(/[^a-z-]/g, '') || 'logo'}-${randomBytes(6).toString('hex')}.${extension}`;
    const url = await putPublicFile(bucket, key, Buffer.from(await file.arrayBuffer()), file.type);

    // Shoppers' browsers load the logo without credentials. If the bucket will not serve
    // the file publicly, saving the URL would only give a broken image, so say so instead.
    if (!(await imageLoads(url))) {
      await deleteFile(bucket, key);
      return fail(
        `The image was stored, but browsers cannot read it from ${url} (the bucket is private, or the public file URL is wrong). ` +
          'Make the bucket publicly readable on the storage side, or set a public file URL (such as a CDN) on the Environment tab, then upload again. ' +
          'Until then the storefront shows the shop name as a text logo.',
        409,
      );
    }
    return ok({ url });
  });
}
