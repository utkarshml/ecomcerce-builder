import { decrypt } from './crypto';
import { query } from './db';

/**
 * Database servers the team owns. Saving a server once lets the wizard offer it by
 * name; each new shop then gets its own database created on the chosen server.
 */

export interface DatabaseServerRow {
  id: string;
  name: string;
  /** Connection string to any database on the server, with a user that may create databases. Encrypted. */
  url_enc: string;
  ca_cert: string | null;
  /** The Cloud Run region closest to this server; preselected for shops created on it. */
  region: string;
  created_at: Date;
}

/** What the browser gets: never the connection string. */
export interface DatabaseServerView {
  id: string;
  name: string;
  host: string;
  region: string;
  stores: number;
}

export async function listDatabaseServers(): Promise<DatabaseServerView[]> {
  const rows = await query<DatabaseServerRow & { stores: string }>(
    `select d.*, (select count(*) from builder_stores s where s.database_server_id = d.id) as stores
       from builder_database_servers d order by d.name`,
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    host: serverHost(row),
    region: row.region,
    stores: Number(row.stores),
  }));
}

export async function findDatabaseServer(id: string): Promise<DatabaseServerRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const rows = await query<DatabaseServerRow>(
    'select * from builder_database_servers where id = $1',
    [id],
  );
  return rows[0] ?? null;
}

export async function insertDatabaseServer(input: {
  name: string;
  urlEnc: string;
  caCert: string | null;
  region: string;
  createdBy: string;
}): Promise<boolean> {
  const rows = await query(
    `insert into builder_database_servers (name, url_enc, ca_cert, region, created_by) values ($1, $2, $3, $4, $5)
     on conflict (name) do nothing returning id`,
    [input.name, input.urlEnc, input.caCert, input.region, input.createdBy],
  );
  return rows.length > 0;
}

/** Forgets a server. Shops already created on it keep working: each has its own saved connection. */
export async function deleteDatabaseServer(id: string): Promise<void> {
  await query('delete from builder_database_servers where id = $1', [id]);
}

export const serverUrl = (server: DatabaseServerRow): string => decrypt(server.url_enc);

function serverHost(server: DatabaseServerRow): string {
  try {
    return new URL(serverUrl(server)).hostname;
  } catch {
    return 'unknown';
  }
}

/** The database a shop gets on a saved server: `shop_` plus its address, e.g. `shop_acme_outfitters`. */
export const shopDatabaseName = (slug: string): string => `shop_${slug.replace(/-/g, '_')}`;

/** The server's connection string pointed at a shop's own database. */
export function shopDatabaseUrl(server: DatabaseServerRow, slug: string): string {
  const url = new URL(serverUrl(server));
  url.pathname = `/${shopDatabaseName(slug)}`;
  return url.toString();
}
