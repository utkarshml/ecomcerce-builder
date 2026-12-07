import { z } from 'zod';
import { fail, handleAsUser, ok, parseBody } from '@/lib/api';
import { encrypt } from '@/lib/crypto';
import { findDatabaseServer, serverUrl, shopDatabaseUrl } from '@/lib/database-servers';
import { checkDatabase, checkDatabaseServer } from '@/lib/provision/database';
import { normalizeDomain } from '@/lib/provision/domains';
import { isBackendRegion } from '@/lib/regions';
import { ReleaseError, usableRelease, type ReleaseRow } from '@/lib/releases';
import { gitDeploysConfigured } from '@/lib/provision/vercel';
import { insertStore } from '@/lib/stores';
import { getStoreTheme } from '@/lib/themes';

const schema = z.object({
  name: z.string().trim().min(2, 'Give the store a name.').max(60),
  // The address becomes part of Cloud Run, Secret Manager, Vercel and database names.
  slug: z
    .string()
    .regex(
      /^[a-z][a-z0-9-]{1,28}[a-z0-9]$/,
      'The store address needs 3 to 30 lowercase letters, digits or hyphens, starting with a letter.',
    ),
  // Only for an all-themes frontend archive or a Git deploy; a standalone frontend release is the theme.
  theme: z
    .string()
    .refine((id) => Boolean(getStoreTheme(id)), 'Choose one of the listed themes.')
    .optional(),
  region: z.string().refine(isBackendRegion, 'Choose one of the listed regions.'),
  contactEmail: z.email("Enter the shop owner's email address."),
  customDomain: z.string().optional(),
  // The database: either a saved server (a database is created on it), or a connection string.
  databaseServerId: z.string().optional(),
  databaseUrl: z.string().optional(),
  caCert: z.string().optional(),
  // Releases to run; left out means the default source (reference backend image / Git branch).
  backendReleaseId: z.uuid().optional(),
  storefrontReleaseId: z.uuid().optional(),
  // What setup loads: selling regions only, regions plus demo data, or nothing.
  catalog: z.enum(['markets', 'demo', 'none']).default('markets'),
});

/** Creates a store and queues its setup. The store page then drives the steps. */
export function POST(request: Request) {
  return handleAsUser(async (user) => {
    const body = await parseBody(request, schema);
    if ('response' in body) return body.response;
    const input = body.data;

    let customDomain: string | null = null;
    if (input.customDomain?.trim()) {
      customDomain = normalizeDomain(input.customDomain);
      if (!customDomain)
        return fail(
          "The customer's domain does not look like a domain name. Use something like shop.example.com.",
        );
    }

    // Everything is checked again here: the browser's earlier test proves nothing to the server.
    let databaseUrl: string;
    let caCert: string | null;
    let databaseServerId: string | null = null;
    if (input.databaseServerId) {
      const server = await findDatabaseServer(input.databaseServerId);
      if (!server) return fail('That database server is no longer saved. Pick another one.');
      const check = await checkDatabaseServer(serverUrl(server), server.ca_cert);
      if (!check.ok) return fail(`${server.name}: ${check.error ?? 'the server check failed.'}`);
      databaseUrl = shopDatabaseUrl(server, input.slug);
      caCert = server.ca_cert;
      databaseServerId = server.id;
    } else {
      if (!input.databaseUrl?.trim())
        return fail('Choose a database server or paste a connection string.');
      databaseUrl = input.databaseUrl.trim();
      caCert = input.caCert?.trim() || null;
      const check = await checkDatabase(databaseUrl, caCert);
      if (!check.ok) return fail(check.error ?? 'The database check failed.');
    }

    let frontend: ReleaseRow | null = null;
    try {
      // The backend image may still be building: setup waits for it.
      if (input.backendReleaseId)
        await usableRelease(input.backendReleaseId, 'backend', { allowBuilding: true });
      if (input.storefrontReleaseId) {
        frontend = await usableRelease(input.storefrontReleaseId, 'storefront', {
          theme: input.theme,
        });
      }
    } catch (error) {
      if (error instanceof ReleaseError) return fail(error.message);
      throw error;
    }
    const theme = frontend?.info?.layout === 'standalone' ? frontend.info.app?.name : input.theme;
    if (!theme) return fail('Choose a frontend release.');
    if (!input.storefrontReleaseId && !gitDeploysConfigured()) {
      return fail('Choose a storefront release: upload one under Releases first.');
    }

    const store = await insertStore({
      createdBy: user.id,
      name: input.name,
      slug: input.slug,
      theme,
      region: input.region,
      contactEmail: input.contactEmail.toLowerCase(),
      customDomain,
      databaseUrlEnc: encrypt(databaseUrl),
      databaseCaCert: caCert,
      databaseServerId,
      createDatabase: databaseServerId !== null,
      backendReleaseId: input.backendReleaseId ?? null,
      storefrontReleaseId: input.storefrontReleaseId ?? null,
      catalog: input.catalog,
    });
    if (!store) return fail('That store address is already taken. Choose another one.', 409);
    return ok({ id: store.id }, 201);
  });
}
