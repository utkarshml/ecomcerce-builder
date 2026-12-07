/** Names of everything a store owns on Google Cloud and Vercel, derived from its address (slug). */
export function resourceNames(slug: string) {
  return {
    service: `store-${slug}`,
    job: `store-${slug}-setup`,
    databaseUrlSecret: `store-${slug}-database-url`,
    databaseCaSecret: `store-${slug}-database-ca`,
    jwtSecret: `store-${slug}-jwt-secret`,
    cookieSecret: `store-${slug}-cookie-secret`,
    vercelProject: `store-${slug}`,
  };
}

/** Secret holding one of the store's own secret environment variables, e.g. REDIS_URL. */
export const envSecretName = (slug: string, variable: string): string =>
  `store-${slug}-env-${variable.toLowerCase().replace(/_/g, '-')}`;

/** Labels on the store's Cloud Run resources and secrets; teardown finds secrets by `store`. */
export const storeLabels = (slug: string) => ({ 'managed-by': 'framework-builder', store: slug });
