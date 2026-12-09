/**
 * Colours of each theme's preset, for the builder's theme picker. The storefronts carry
 * their own copy of the full preset; the builder only needs these swatches.
 * Values are HSL triplets ("hue saturation% lightness%"), as the storefront CSS uses them.
 */
export interface ThemePresetColors {
  background: string;
  foreground: string;
  primary: string;
  secondary: string;
  muted: string;
}

const PRESETS: Record<string, { colors: ThemePresetColors }> = {
  electro: {
    colors: {
      background: '0 0% 100%',
      foreground: '222 47% 11%',
      primary: '217 91% 52%',
      secondary: '38 92% 50%',
      muted: '210 40% 96%',
    },
  },
  atelier: {
    colors: {
      background: '36 33% 97%',
      foreground: '24 10% 12%',
      primary: '24 10% 12%',
      secondary: '28 45% 62%',
      muted: '36 20% 92%',
    },
  },
  lagoon: {
    colors: {
      background: '0 0% 100%',
      foreground: '200 30% 14%',
      primary: '184 78% 34%',
      secondary: '16 90% 60%',
      muted: '190 30% 95%',
    },
  },
  redline: {
    colors: {
      background: '0 0% 100%',
      foreground: '0 0% 6%',
      primary: '354 85% 48%',
      secondary: '0 0% 10%',
      muted: '0 0% 95%',
    },
  },
};

export function getThemePreset(id: string): { colors: ThemePresetColors } {
  return PRESETS[id] ?? PRESETS.electro;
}
