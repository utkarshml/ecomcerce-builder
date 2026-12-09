import { z } from 'zod';
import { handleAsUser, ok, parseBody } from '@/lib/api';
import { createRelease, listReleases, MAX_UPLOAD_BYTES } from '@/lib/releases';

const schema = z.object({
  kind: z.enum(['backend', 'storefront'], 'Choose frontend or backend.'),
  version: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{1,40}$/, 'The version may use letters, digits, dots, dashes and underscores (up to 40).'),
  notes: z.string().trim().max(500).optional(),
  size: z
    .number()
    .int()
    .positive('The file is empty.')
    .max(MAX_UPLOAD_BYTES, 'The archive is larger than 500 MB. Leave node_modules and build output out.'),
  format: z.enum(['tar.gz', 'zip']),
});

export function GET() {
  return handleAsUser(async () => ok(await listReleases()));
}

/** Registers a release; the browser then sends the archive to the returned upload address. */
export function POST(request: Request) {
  return handleAsUser(async (user) => {
    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;
    const { kind, version, notes, size, format } = body.data;
    return ok(
      await createRelease({ kind, version, notes: notes || null, size, format, createdBy: user.id }),
      201,
    );
  });
}
