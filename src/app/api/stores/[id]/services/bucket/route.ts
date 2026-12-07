import { z } from 'zod';
import { fail, handleAsUser, ok, parseBody } from '@/lib/api';
import { removeBucket, saveBucket, servicesView, testBucket } from '@/lib/services';
import { findStore } from '@/lib/stores';

const schema = z.object({
  action: z.enum(['test', 'save']),
  config: z.object({
    endpoint: z
      .union([
        z.literal(''),
        z.url('The endpoint must be a full URL, e.g. https://<account>.r2.cloudflarestorage.com'),
      ])
      .optional(),
    bucket: z.string().trim().min(1, 'Enter the bucket name.').max(63),
    region: z
      .string()
      .trim()
      .min(1, 'Enter the region (use "auto" for Cloudflare R2 and Google Cloud Storage).')
      .max(40),
    accessKeyId: z.string().trim().min(1, 'Enter the access key id.').max(256),
    // Empty keeps the saved key.
    secretAccessKey: z.string().max(512).default(''),
    fileUrl: z.url('Enter the public URL files are served from.'),
    prefix: z.string().trim().max(100).optional(),
    forcePathStyle: z.boolean().default(false),
    aclNone: z.boolean().default(false),
  }),
});

/** Tests, or tests and saves, the shop's file storage bucket. */
export function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    if (!store) return fail('Store not found.', 404);
    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;
    const config = {
      ...body.data.config,
      endpoint: body.data.config.endpoint || undefined,
      prefix: body.data.config.prefix || undefined,
    };

    const check =
      body.data.action === 'save'
        ? await saveBucket(store, config)
        : await testBucket(store, config);
    return ok({ check, services: await servicesView(store.id) });
  });
}

export function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handleAsUser(async () => {
    const { id } = await context.params;
    const store = await findStore(id);
    if (!store) return fail('Store not found.', 404);
    await removeBucket(store);
    return ok({ services: await servicesView(store.id) });
  });
}
