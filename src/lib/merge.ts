const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Lays `overrides` over `base`: objects merge key by key, while arrays and scalars
 * replace the base value. The same rule packages/config uses for store.config.ts.
 */
export function mergeConfigOverrides<T>(base: T, overrides: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(overrides)) {
    return (overrides === undefined ? base : overrides) as T;
  }
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    merged[key] = mergeConfigOverrides(merged[key], value);
  }
  return merged as T;
}
