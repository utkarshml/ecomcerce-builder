import { z } from 'zod';
import { query } from './db';
import { mergeConfigOverrides } from './merge';
import type { StoreRow } from './stores';

/**
 * The part of a theme's store.config.ts the team sets per shop: branding, contact
 * details, SEO, social links and features. It is passed to the storefront build as
 * NEXT_PUBLIC_STORE_CONFIG_OVERRIDES and laid over the theme's config, so everything
 * not set here (layout, sections, navigation) stays as the theme defines it.
 * The field names follow packages/config/src/validation/schema.ts.
 */

const optionalText = (max: number) => z.string().trim().max(max).optional();
const optionalUrl = z
  .union([z.literal(''), z.url('Enter a full URL starting with https://')])
  .optional();

export const SOCIAL_NETWORKS = [
  'facebook',
  'instagram',
  'x',
  'linkedin',
  'youtube',
  'tiktok',
  'pinterest',
] as const;

export const storeSettingsSchema = z.object({
  store: z.object({
    name: z.string().trim().min(1, 'The shop needs a name.').max(80),
    email: z.email('Enter a valid contact email.'),
    phone: optionalText(40),
    address: optionalText(200),
    logo: z
      .object({
        url: optionalUrl,
        darkUrl: optionalUrl,
        alt: optionalText(120),
        text: optionalText(60),
      })
      .default({}),
  }),
  seo: z
    .object({
      siteTitle: optionalText(120),
      siteDescription: optionalText(300),
      ogImage: optionalUrl,
      twitterHandle: optionalText(40),
    })
    .default({}),
  theme: z
    .object({
      darkMode: z.boolean().optional(),
      defaultColorMode: z.enum(['light', 'dark', 'system']).optional(),
    })
    .default({}),
  footer: z
    .object({
      // An empty link hides that network, including links the theme's demo config sets.
      socialLinks: z
        .partialRecord(z.enum(SOCIAL_NETWORKS), z.union([z.literal(''), z.url()]))
        .default({}),
      copyrightText: optionalText(200),
      showPaymentIcons: z.boolean().optional(),
    })
    .default({ socialLinks: {} }),
  features: z
    .object({
      wishlist: z.boolean().optional(),
      search: z.boolean().optional(),
      newsletter: z.boolean().optional(),
      reviews: z.boolean().optional(),
    })
    .default({}),
});

export type StoreSettings = z.infer<typeof storeSettingsSchema>;

/** What a shop starts with: its name and contact email, the rest from the theme. */
export function defaultSettings(store: Pick<StoreRow, 'name' | 'contact_email'>): StoreSettings {
  return {
    store: {
      name: store.name,
      email: store.contact_email,
      logo: { text: store.name, alt: store.name },
    },
    seo: { siteTitle: store.name },
    theme: {},
    footer: { socialLinks: {} },
    features: {},
  };
}

/** The shop's saved settings over its defaults. */
export function currentSettings(store: StoreRow): StoreSettings {
  return mergeConfigOverrides(defaultSettings(store), store.config ?? {});
}

/** Drops empty optional text so it falls back to the theme instead of blanking it. Empty social links stay: they hide a network. */
function compact(settings: StoreSettings): Record<string, unknown> {
  const strip = (value: unknown, keepEmpty: boolean): unknown => {
    if (typeof value === 'string') return value === '' && !keepEmpty ? undefined : value;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const entries = Object.entries(value).map(
        ([key, inner]) => [key, strip(inner, keepEmpty)] as const,
      );
      const kept = entries.filter(([, inner]) => inner !== undefined);
      return Object.fromEntries(kept);
    }
    return value;
  };
  const { footer, ...rest } = settings;
  const { socialLinks, ...footerRest } = footer;
  return {
    ...(strip(rest, false) as object),
    footer: { ...(strip(footerRest, false) as object), socialLinks },
  };
}

/**
 * Saves the settings. The shop name is also kept on the store record (lists, backend
 * STORE_NAME); the contact email is not, because the record's email is the owner's
 * admin login, which setup uses and which must not change with the storefront address.
 */
export async function saveSettings(store: StoreRow, settings: StoreSettings): Promise<void> {
  await query(
    'update builder_stores set config = $2, name = $3, updated_at = now() where id = $1',
    [store.id, JSON.stringify(compact(settings)), settings.store.name],
  );
}

/** True when `url` answers with an image (the storefront would show it). */
export async function imageLoads(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(10_000),
      cache: 'no-store',
    });
    const type = response.headers.get('content-type') ?? '';
    await response.body?.cancel().catch(() => undefined);
    return response.ok && (type.startsWith('image/') || type === 'application/octet-stream');
  } catch {
    return false;
  }
}

const IMAGE_FIELDS: Array<{
  label: string;
  get: (s: StoreSettings) => string | undefined;
  clear: (s: StoreSettings) => void;
}> = [
  {
    label: 'Logo',
    get: (s) => s.store.logo.url,
    clear: (s) => void (s.store.logo.url = undefined),
  },
  {
    label: 'Dark logo',
    get: (s) => s.store.logo.darkUrl,
    clear: (s) => void (s.store.logo.darkUrl = undefined),
  },
  {
    label: 'Sharing image',
    get: (s) => s.seo.ogImage,
    clear: (s) => void (s.seo.ogImage = undefined),
  },
];

/** The image settings whose URL does not load, as "Logo", "Dark logo"… with the URL. */
export async function brokenImages(
  settings: StoreSettings,
): Promise<Array<{ label: string; url: string }>> {
  const checks = await Promise.all(
    IMAGE_FIELDS.map(async (field) => {
      const url = field.get(settings);
      return url && !(await imageLoads(url)) ? { label: field.label, url } : null;
    }),
  );
  return checks.filter((entry): entry is { label: string; url: string } => entry !== null);
}

/**
 * The overrides for a deploy, with images that do not load left out so the theme's
 * own default (usually the shop name as a text logo) is used instead of a broken image.
 */
export async function deployableOverrides(
  store: StoreRow,
  storefrontUrl: string,
): Promise<{ overrides: Record<string, unknown>; dropped: string[] }> {
  const settings = currentSettings(store);
  const broken = await brokenImages(settings);
  for (const entry of broken)
    IMAGE_FIELDS.find((field) => field.label === entry.label)?.clear(settings);
  const compacted = compact(settings) as { store: Record<string, unknown> };
  return {
    overrides: { ...compacted, store: { ...compacted.store, url: storefrontUrl } },
    dropped: broken.map((entry) => entry.label.toLowerCase()),
  };
}

/** What the storefront build receives as NEXT_PUBLIC_STORE_CONFIG_OVERRIDES. */
export function storeConfigOverrides(
  store: StoreRow,
  storefrontUrl: string,
): Record<string, unknown> {
  const settings = compact(currentSettings(store)) as { store: Record<string, unknown> };
  return { ...settings, store: { ...settings.store, url: storefrontUrl } };
}
