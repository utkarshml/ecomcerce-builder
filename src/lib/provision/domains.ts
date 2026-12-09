import { updateStore, type StoreRow } from '../stores';
import * as runtime from './runtime';
import { corsEnv } from '../env';
import { resourceNames } from './names';
import * as vercel from './vercel';

/** A DNS record the owner must create at their domain registrar. */
export interface DnsRecord {
  purpose: string;
  type: string;
  name: string;
  value: string;
}

export interface DomainStatus {
  domain: string | null;
  /** Vercel has confirmed the owner controls the domain. */
  verified: boolean;
  /** The domain's DNS points at the storefront. */
  configured: boolean;
  records: DnsRecord[];
}

const DOMAIN_PATTERN = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function normalizeDomain(input: string): string | null {
  const domain = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
  return DOMAIN_PATTERN.test(domain) ? domain : null;
}

/** Attaches a custom domain to the store's storefront and remembers it. */
export async function connectDomain(store: StoreRow, domain: string): Promise<DomainStatus> {
  if (!store.vercel_project_id)
    throw new Error(
      'The storefront is not deployed yet, so there is nothing to attach a domain to.',
    );
  await vercel.addDomain(store.vercel_project_id, domain);
  await updateStore(store.id, { custom_domain: domain });
  return domainStatus({ ...store, custom_domain: domain });
}

/**
 * Where a custom domain stands, with the DNS records still to be created. Once the
 * domain works, the backend is told to accept requests coming from it.
 */
export async function domainStatus(store: StoreRow): Promise<DomainStatus> {
  const domain = store.custom_domain;
  if (!domain || !store.vercel_project_id)
    return { domain: null, verified: false, configured: false, records: [] };

  const [projectDomain, config] = await Promise.all([
    vercel.getProjectDomain(store.vercel_project_id, domain),
    vercel.getDomainConfig(domain),
  ]);
  let verified = projectDomain?.verified ?? false;
  if (projectDomain && !verified) {
    // Ask Vercel to look again; it only re-checks ownership records on request.
    verified = (
      await vercel.verifyDomain(store.vercel_project_id, domain).catch(() => projectDomain)
    ).verified;
  }
  const configured = !config.misconfigured;

  const records: DnsRecord[] = [];
  if (!verified) {
    for (const item of projectDomain?.verification ?? []) {
      records.push({
        purpose: 'Proves the owner controls the domain',
        type: item.type,
        name: item.domain,
        value: item.value,
      });
    }
  }
  if (!configured) {
    const subdomain = domain.split('.').length > 2 ? domain.split('.')[0] : null;
    records.push({
      purpose: 'For a subdomain such as shop.example.com',
      type: 'CNAME',
      name: subdomain ?? 'www',
      value: config.recommendedCNAME?.[0]?.value ?? 'cname.vercel-dns.com',
    });
    records.push({
      purpose: 'For a root domain such as example.com',
      type: 'A',
      name: '@',
      value: config.recommendedIPv4?.[0]?.value?.[0] ?? '76.76.21.21',
    });
  }

  if (verified && configured) await allowDomainOnBackend(store);
  return { domain, verified, configured, records };
}

/** Adds the custom domain to the backend's allowed origins, unless it is there already. */
async function allowDomainOnBackend(store: StoreRow): Promise<void> {
  const service = await runtime.getService(store.region, resourceNames(store.slug).service);
  if (!service) return;
  const wanted = corsEnv(store);
  const current = service.template.containers[0]?.env ?? [];
  const upToDate = Object.entries(wanted).every(([name, value]) =>
    current.some((entry) => entry.name === name && 'value' in entry && entry.value === value),
  );
  if (!upToDate) await runtime.updateServiceEnv(service, wanted);
}
