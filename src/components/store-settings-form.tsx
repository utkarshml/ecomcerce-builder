'use client';

import { ImageUp, LoaderCircle, Rocket, Save } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api, errorMessage } from '@/lib/client';
import type { StoreSettings } from '@/lib/store-settings';
import { Button, Card, Field, Input, Notice, Select, Textarea } from './ui';

const SOCIAL_LABELS: Record<string, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  x: 'X (Twitter)',
  linkedin: 'LinkedIn',
  youtube: 'YouTube',
  tiktok: 'TikTok',
  pinterest: 'Pinterest',
};
const FEATURES: Array<{ key: keyof StoreSettings['features']; label: string; hint: string }> = [
  { key: 'search', label: 'Search', hint: 'Product search in the header.' },
  { key: 'wishlist', label: 'Wishlist', hint: 'Customers can save products for later.' },
  { key: 'reviews', label: 'Reviews', hint: 'Ratings on products and the reviews section.' },
  { key: 'newsletter', label: 'Newsletter', hint: 'Sign-up form in the footer.' },
];

interface Props {
  storeId: string;
  initial: StoreSettings;
  networks: readonly string[];
  /** Images are stored in the shop's bucket; without one, only URLs can be entered. */
  bucketConnected: boolean;
  canRedeploy: boolean;
}

/** Edits the shop's branding, contact details, SEO, social links and features (store.config). */
export function StoreSettingsForm({
  storeId,
  initial,
  networks,
  bucketConnected,
  canRedeploy,
}: Props) {
  const router = useRouter();
  const [settings, setSettings] = useState<StoreSettings>(initial);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const [redeploying, setRedeploying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  // Small helpers to update one nested field without repeating the spread chain.
  const set = <S extends keyof StoreSettings>(section: S, patch: Partial<StoreSettings[S]>) => {
    setSaved(false);
    setSettings((current) => ({ ...current, [section]: { ...current[section], ...patch } }));
  };
  const setLogo = (patch: Partial<StoreSettings['store']['logo']>) =>
    set('store', { logo: { ...settings.store.logo, ...patch } });

  async function upload(purpose: 'logo' | 'logo-dark' | 'og-image', file: File) {
    setUploading(purpose);
    setError(null);
    try {
      const form = new FormData();
      form.set('file', file);
      form.set('purpose', purpose);
      const response = await fetch(`/api/stores/${storeId}/logo`, { method: 'POST', body: form });
      const data = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!response.ok || !data.url)
        throw new Error(data.error ?? `The upload failed (${response.status}).`);
      if (purpose === 'logo') setLogo({ url: data.url });
      else if (purpose === 'logo-dark') setLogo({ darkUrl: data.url });
      else set('seo', { ogImage: data.url });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setUploading(null);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const result = await api<{ settings: StoreSettings; warnings: string[] }>(
        `/api/stores/${storeId}/settings`,
        {
          method: 'PUT',
          body: settings,
        },
      );
      setSettings(result.settings);
      setWarnings(result.warnings);
      setSaved(true);
      router.refresh();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  async function redeploy() {
    setRedeploying(true);
    setError(null);
    try {
      await api(`/api/stores/${storeId}/redeploy`, { method: 'POST' });
      router.push(`/stores/${storeId}`);
      router.refresh();
    } catch (caught) {
      setError(errorMessage(caught));
      setRedeploying(false);
    }
  }

  const imageField = (
    purpose: 'logo' | 'logo-dark' | 'og-image',
    label: string,
    value: string | undefined,
    onChange: (url: string) => void,
    hint: ReactNode,
  ) => (
    <Field label={label} hint={hint}>
      <div className="flex flex-wrap items-center gap-3">
        {value ? (
          // The logo preview shows what the storefront will load.
          <img
            src={value}
            alt=""
            className="h-10 max-w-40 rounded border border-zinc-200 bg-zinc-50 object-contain p-1"
          />
        ) : null}
        <Input
          value={value ?? ''}
          onChange={(event) => onChange(event.target.value)}
          placeholder="https://…"
          className="min-w-56 flex-1 font-mono text-xs"
        />
        <label
          className={`inline-flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-zinc-300 bg-white px-3 text-sm font-medium text-zinc-800 hover:bg-zinc-100 ${bucketConnected ? '' : 'pointer-events-none opacity-50'}`}
        >
          {uploading === purpose ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden />
          ) : (
            <ImageUp className="size-4" aria-hidden />
          )}
          Upload
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml,image/avif"
            className="sr-only"
            disabled={!bucketConnected || uploading !== null}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void upload(purpose, file);
              event.target.value = '';
            }}
          />
        </label>
      </div>
    </Field>
  );

  return (
    <form onSubmit={save} className="space-y-6">
      {!bucketConnected ? (
        <Notice tone="info">
          To upload images, connect the shop&apos;s file storage on the{' '}
          <Link
            href={`/stores/${storeId}/environment`}
            className="font-medium text-indigo-600 hover:underline"
          >
            Environment
          </Link>{' '}
          tab. You can still paste image URLs.
        </Notice>
      ) : null}

      <Card>
        <h2 className="text-base font-semibold">Brand and contact</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Shop name">
            <Input
              value={settings.store.name}
              onChange={(event) => set('store', { name: event.target.value })}
              required
            />
          </Field>
          <Field
            label="Contact email"
            hint="Shown on the storefront. The admin login does not change."
          >
            <Input
              type="email"
              value={settings.store.email}
              onChange={(event) => set('store', { email: event.target.value })}
              required
            />
          </Field>
          <Field label="Phone (optional)">
            <Input
              value={settings.store.phone ?? ''}
              onChange={(event) => set('store', { phone: event.target.value })}
            />
          </Field>
          <Field label="Address (optional)">
            <Input
              value={settings.store.address ?? ''}
              onChange={(event) => set('store', { address: event.target.value })}
            />
          </Field>
        </div>
        <div className="mt-4 space-y-4">
          {imageField(
            'logo',
            'Logo',
            settings.store.logo.url,
            (url) => setLogo({ url }),
            'Shown in the header and footer. Without one, the logo text is shown.',
          )}
          {imageField(
            'logo-dark',
            'Logo for dark backgrounds (optional)',
            settings.store.logo.darkUrl,
            (url) => setLogo({ darkUrl: url }),
            'Used where the theme shows the logo on a dark background.',
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Logo text" hint="Shown when there is no logo image.">
              <Input
                value={settings.store.logo.text ?? ''}
                onChange={(event) => setLogo({ text: event.target.value })}
              />
            </Field>
            <Field label="Logo description" hint="Read out by screen readers.">
              <Input
                value={settings.store.logo.alt ?? ''}
                onChange={(event) => setLogo({ alt: event.target.value })}
              />
            </Field>
          </div>
        </div>
      </Card>

      <Card>
        <h2 className="text-base font-semibold">Search engines and sharing</h2>
        <div className="mt-4 space-y-4">
          <Field label="Site title" hint="Shown in browser tabs and search results.">
            <Input
              value={settings.seo.siteTitle ?? ''}
              onChange={(event) => set('seo', { siteTitle: event.target.value })}
            />
          </Field>
          <Field label="Site description">
            <Textarea
              rows={2}
              className="font-sans text-sm"
              value={settings.seo.siteDescription ?? ''}
              onChange={(event) => set('seo', { siteDescription: event.target.value })}
            />
          </Field>
          {imageField(
            'og-image',
            'Sharing image (optional)',
            settings.seo.ogImage,
            (url) => set('seo', { ogImage: url }),
            'Shown when a link to the shop is shared. About 1200 × 630 pixels.',
          )}
          <Field label="X (Twitter) handle (optional)">
            <Input
              value={settings.seo.twitterHandle ?? ''}
              onChange={(event) => set('seo', { twitterHandle: event.target.value })}
              placeholder="@shopname"
            />
          </Field>
        </div>
      </Card>

      <Card>
        <h2 className="text-base font-semibold">Social links</h2>
        <p className="mt-1 text-sm text-zinc-500">
          Leave a field empty to hide that network, including any the theme shows by default.
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {networks.map((network) => (
            <Field key={network} label={SOCIAL_LABELS[network] ?? network}>
              <Input
                value={
                  settings.footer.socialLinks[
                    network as keyof StoreSettings['footer']['socialLinks']
                  ] ?? ''
                }
                onChange={(event) =>
                  set('footer', {
                    socialLinks: { ...settings.footer.socialLinks, [network]: event.target.value },
                  })
                }
                placeholder="https://…"
              />
            </Field>
          ))}
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Copyright line (optional)" hint="{year} and {storeName} are filled in.">
            <Input
              value={settings.footer.copyrightText ?? ''}
              onChange={(event) => set('footer', { copyrightText: event.target.value })}
              placeholder="© {year} {storeName}"
            />
          </Field>
          <Field label="Payment icons in the footer">
            <Select
              value={
                settings.footer.showPaymentIcons === undefined
                  ? ''
                  : String(settings.footer.showPaymentIcons)
              }
              onChange={(event) =>
                set('footer', {
                  showPaymentIcons:
                    event.target.value === '' ? undefined : event.target.value === 'true',
                })
              }
            >
              <option value="">As the theme sets it</option>
              <option value="true">Show</option>
              <option value="false">Hide</option>
            </Select>
          </Field>
        </div>
      </Card>

      <Card>
        <h2 className="text-base font-semibold">Features and appearance</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {FEATURES.map((feature) => (
            <Field key={feature.key} label={feature.label} hint={feature.hint}>
              <Select
                value={
                  settings.features[feature.key] === undefined
                    ? ''
                    : String(settings.features[feature.key])
                }
                onChange={(event) =>
                  set('features', {
                    [feature.key]:
                      event.target.value === '' ? undefined : event.target.value === 'true',
                  })
                }
              >
                <option value="">As the theme sets it</option>
                <option value="true">On</option>
                <option value="false">Off</option>
              </Select>
            </Field>
          ))}
          <Field label="Dark mode">
            <Select
              value={settings.theme.darkMode === undefined ? '' : String(settings.theme.darkMode)}
              onChange={(event) =>
                set('theme', {
                  darkMode: event.target.value === '' ? undefined : event.target.value === 'true',
                })
              }
            >
              <option value="">As the theme sets it</option>
              <option value="true">Available</option>
              <option value="false">Off</option>
            </Select>
          </Field>
          <Field label="Colour mode visitors start in">
            <Select
              value={settings.theme.defaultColorMode ?? ''}
              onChange={(event) =>
                set('theme', {
                  defaultColorMode: (event.target.value ||
                    undefined) as StoreSettings['theme']['defaultColorMode'],
                })
              }
            >
              <option value="">As the theme sets it</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
              <option value="system">Follow the device</option>
            </Select>
          </Field>
        </div>
      </Card>

      {error ? <Notice tone="error">{error}</Notice> : null}
      {warnings.map((warning) => (
        <Notice key={warning} tone="warning">
          {warning}
        </Notice>
      ))}
      {saved ? (
        <Notice tone="success">
          Saved. The storefront picks the changes up on its next deploy.
        </Notice>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={saving}>
          {saving ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden />
          ) : (
            <Save className="size-4" aria-hidden />
          )}
          Save settings
        </Button>
        {saved && canRedeploy ? (
          <Button variant="secondary" onClick={redeploy} disabled={redeploying}>
            {redeploying ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : (
              <Rocket className="size-4" aria-hidden />
            )}
            Redeploy storefront now
          </Button>
        ) : null}
      </div>
    </form>
  );
}
