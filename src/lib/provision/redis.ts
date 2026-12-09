import net from 'node:net';
import tls from 'node:tls';

/**
 * Checks a Redis connection string by connecting, signing in if the URL has a password,
 * selecting the database the URL names (redis://host:6379/3), and sending PING. Speaks
 * the plain Redis protocol; `rediss://` uses TLS. `flush` also empties that database.
 */

export interface RedisCheck {
  ok: boolean;
  error?: string;
  roundTripMs?: number;
  /** Keys copied from the shop's previous Redis, when asked to. */
  copied?: number;
}

const command = (...parts: string[]) =>
  `*${parts.length}\r\n${parts.map((part) => `$${Buffer.byteLength(part)}\r\n${part}\r\n`).join('')}`;

export async function checkRedis(
  raw: string,
  options: { flush?: boolean } = {},
): Promise<RedisCheck> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return {
      ok: false,
      error:
        'This is not a valid connection string. It should look like rediss://default:password@host:6379',
    };
  }
  if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') {
    return { ok: false, error: 'The connection string must start with redis:// or rediss://' };
  }
  if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)) {
    return {
      ok: false,
      error:
        'Inside the store backend container, localhost is the container itself. Use framework-redis for the Redis on this server.',
    };
  }

  const port = Number(url.port || 6379);
  const username = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  const database = url.pathname.replace(/^\//, '');
  if (database && !/^\d{1,3}$/.test(database))
    return { ok: false, error: `"/${database}" is not a Redis database number. Use e.g. /0 or /3.` };
  const steps = [
    ...(password
      ? [username ? command('AUTH', username, password) : command('AUTH', password)]
      : []),
    ...(database ? [command('SELECT', database)] : []),
    ...(options.flush ? [command('FLUSHDB')] : []),
    command('PING'),
  ];

  return new Promise<RedisCheck>((resolve) => {
    let started = 0;
    let buffer = '';
    let sent = 0;
    const finish = (result: RedisCheck) => {
      socket.destroy();
      resolve(result);
    };
    const onConnect = () => {
      started = performance.now();
      socket.write(steps[sent++]);
    };
    const socket =
      url.protocol === 'rediss:'
        ? tls.connect({ host: url.hostname, port, servername: url.hostname }, onConnect)
        : net.connect({ host: url.hostname, port }, onConnect);
    socket.setTimeout(10_000, () =>
      finish({
        ok: false,
        error:
          'Redis did not answer in time. Check the host and port, and that it accepts outside connections.',
      }),
    );
    socket.on('error', (error: NodeJS.ErrnoException) =>
      finish({
        ok: false,
        error:
          error.code === 'ENOTFOUND'
            ? `The host "${url.hostname}" could not be found.`
            : error.code === 'ECONNREFUSED'
              ? 'Redis refused the connection. Check the host and port.'
              : /wrong version number|EPROTO/i.test(error.message)
                ? 'This server does not speak TLS. Use redis:// instead of rediss://.'
                : `Could not connect: ${error.message}`,
      }),
    );
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      while (buffer.includes('\r\n')) {
        const line = buffer.slice(0, buffer.indexOf('\r\n'));
        buffer = buffer.slice(line.length + 2);
        if (line.startsWith('-')) {
          const message = line.slice(1);
          finish({
            ok: false,
            error: /WRONGPASS|invalid password|NOAUTH/i.test(message)
              ? 'The user name or password is wrong.'
              : /DB index is out of range/i.test(message)
                ? `Redis has no database ${database}; it has fewer databases than that.`
                : `Redis answered: ${message}`,
          });
          return;
        }
        if (sent < steps.length) {
          socket.write(steps[sent++]);
        } else if (line === '+PONG') {
          finish({ ok: true, roundTripMs: Math.round(performance.now() - started) });
          return;
        }
      }
    });
  });
}

// --- Copying data between two Redis databases -------------------------------------------

type Reply = string | number | Buffer | null | Reply[] | ReplyError;

class ReplyError {
  constructor(public readonly message: string) {}
}

/** Reads one reply from `buffer` at `offset`; undefined while it has not fully arrived. */
function parseReply(buffer: Buffer, offset: number): [Reply, number] | undefined {
  const end = buffer.indexOf('\r\n', offset);
  if (end < 0) return undefined;
  const type = String.fromCharCode(buffer[offset]);
  const line = buffer.toString('utf8', offset + 1, end);
  const next = end + 2;
  if (type === '+') return [line, next];
  if (type === '-') return [new ReplyError(line), next];
  if (type === ':') return [Number(line), next];
  if (type === '$') {
    const size = Number(line);
    if (size < 0) return [null, next];
    if (buffer.length < next + size + 2) return undefined;
    return [buffer.subarray(next, next + size), next + size + 2];
  }
  if (type === '*') {
    const count = Number(line);
    if (count < 0) return [null, next];
    const items: Reply[] = [];
    let position = next;
    for (let index = 0; index < count; index++) {
      const item = parseReply(buffer, position);
      if (!item) return undefined;
      items.push(item[0]);
      position = item[1];
    }
    return [items, position];
  }
  throw new Error(`Unexpected reply from Redis: ${line.slice(0, 80)}`);
}

const encode = (parts: Array<string | Buffer>) =>
  Buffer.concat([
    Buffer.from(`*${parts.length}\r\n`),
    ...parts.flatMap((part) => {
      const data = typeof part === 'string' ? Buffer.from(part) : part;
      return [Buffer.from(`$${data.length}\r\n`), data, Buffer.from('\r\n')];
    }),
  ]);

/** A connection that sends commands in order and hands back their replies (binary-safe). */
class RedisClient {
  private buffer = Buffer.alloc(0);
  private waiting: Array<{ resolve: (reply: Reply) => void; reject: (error: Error) => void }> = [];
  private failure: Error | null = null;

  private constructor(private readonly socket: net.Socket) {
    socket.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      for (;;) {
        const parsed = parseReply(this.buffer, 0);
        if (!parsed) break;
        this.buffer = this.buffer.subarray(parsed[1]);
        this.waiting.shift()?.resolve(parsed[0]);
      }
    });
    const fail = (error: Error) => {
      this.failure = error;
      for (const entry of this.waiting.splice(0)) entry.reject(error);
    };
    socket.on('error', fail);
    socket.on('close', () => fail(new Error('Redis closed the connection.')));
  }

  static async open(raw: string): Promise<RedisClient> {
    const url = new URL(raw.trim());
    const port = Number(url.port || 6379);
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const connected =
        url.protocol === 'rediss:'
          ? tls.connect({ host: url.hostname, port, servername: url.hostname }, () =>
              resolve(connected),
            )
          : net.connect({ host: url.hostname, port }, () => resolve(connected));
      connected.once('error', reject);
      connected.setTimeout(15_000, () => connected.destroy(new Error('Redis did not answer in time.')));
    });
    socket.setTimeout(0);
    const client = new RedisClient(socket);
    const username = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    if (password) await client.ok(...(username ? ['AUTH', username, password] : ['AUTH', password]));
    const database = url.pathname.replace(/^\//, '');
    if (database) await client.ok('SELECT', database);
    return client;
  }

  command(...parts: Array<string | Buffer>): Promise<Reply> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.waiting.push({ resolve, reject });
      this.socket.write(encode(parts));
    });
  }

  /** A command whose error reply should throw. */
  async ok(...parts: Array<string | Buffer>): Promise<Reply> {
    const reply = await this.command(...parts);
    if (reply instanceof ReplyError) throw new Error(reply.message);
    return reply;
  }

  close() {
    this.socket.destroy();
  }
}

/**
 * Copies every key of one Redis database into another, with its remaining lifetime
 * (DUMP and RESTORE, replacing keys of the same name). The source is only read.
 */
export async function copyRedis(
  fromUrl: string,
  toUrl: string,
): Promise<{ ok: true; copied: number } | { ok: false; error: string }> {
  let source: RedisClient | undefined;
  let target: RedisClient | undefined;
  try {
    source = await RedisClient.open(fromUrl);
    target = await RedisClient.open(toUrl);
    let cursor = '0';
    let copied = 0;
    do {
      const [next, keys] = (await source.ok('SCAN', cursor, 'COUNT', '500')) as [Buffer, Buffer[]];
      cursor = next.toString();
      for (const key of keys) {
        const [ttl, payload] = await Promise.all([
          source.ok('PTTL', key) as Promise<number>,
          source.ok('DUMP', key) as Promise<Buffer | null>,
        ]);
        if (payload === null || ttl === -2) continue; // expired meanwhile
        const restored = await target.command('RESTORE', key, String(Math.max(ttl, 0)), payload, 'REPLACE');
        if (restored instanceof ReplyError) {
          throw new Error(
            /payload version|checksum/i.test(restored.message)
              ? 'The new Redis is an older version and cannot take this data. Connect it without copying; the cache fills again by itself.'
              : `The new Redis refused the data: ${restored.message}`,
          );
        }
        copied++;
      }
    } while (cursor !== '0');
    return { ok: true, copied };
  } catch (error) {
    return { ok: false, error: `Copying the Redis data failed: ${(error as Error).message}` };
  } finally {
    source?.close();
    target?.close();
  }
}
