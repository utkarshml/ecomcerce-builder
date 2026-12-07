// The presets entry has no React code, so the builder (React 19) can read the
// colours without pulling in the theme package's React 18 components.
import { getThemePreset } from '@framework/theme/presets';

/**
 * The themes an owner can pick. Each one is a storefront app in this repository
 * (its `store.config.ts` chooses the layout variants and the theme preset), so
 * adding a theme here means adding its app directory.
 */
export interface StoreTheme {
  id: string;
  name: string;
  description: string;
  /** Root directory of the theme's storefront app, as Vercel needs it. */
  appDirectory: string;
}

export const STORE_THEMES: StoreTheme[] = [
  {
    id: 'electro',
    name: 'Electro',
    description: 'Modern electronics megastore.',
    appDirectory: 'apps/storefront',
  },
  {
    id: 'atelier',
    name: 'Atelier',
    description: 'Editorial lifestyle store: clothing, accessories, home and wellness.',
    appDirectory: 'apps/storefront-atelier',
  },
  {
    id: 'lagoon',
    name: 'Lagoon',
    description: 'Friendly multi-department marketplace.',
    appDirectory: 'apps/storefront-lagoon',
  },
  {
    id: 'redline',
    name: 'Redline',
    description: 'Bold, high-contrast general store.',
    appDirectory: 'apps/storefront-redline',
  },
];

/** A theme by id; also matches an uploaded frontend named after it (e.g. "redline-frontend"). */
export function getStoreTheme(id: string): StoreTheme | undefined {
  return STORE_THEMES.find((theme) => theme.id === id || `${theme.id}-frontend` === id);
}

export interface ThemeSwatch extends StoreTheme {
  colors: {
    background: string;
    foreground: string;
    primary: string;
    secondary: string;
    muted: string;
  };
}

/** Themes with their real colours, read from the theme presets the storefronts use. */
export function themeSwatches(): ThemeSwatch[] {
  return STORE_THEMES.map((theme) => {
    const { colors } = getThemePreset(theme.id);
    const hsl = (value: string) => `hsl(${value})`;
    return {
      ...theme,
      colors: {
        background: hsl(colors.background),
        foreground: hsl(colors.foreground),
        primary: hsl(colors.primary),
        secondary: hsl(colors.secondary),
        muted: hsl(colors.muted),
      },
    };
  });
}
