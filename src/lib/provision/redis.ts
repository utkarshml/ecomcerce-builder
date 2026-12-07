import net from 'node:net';
import tls from 'node:tls';

/**
 * Checks a Redis connection string by connecting, signing in if the URL has a password,
 * and sending PING. Speaks the plain Redis protocol; `rediss://` uses TLS.
 */

export interface RedisCheck {
  ok: boolean;
  error?: string;
  roundTripMs?: number;
}

const command = (...parts: string[]) =>
  `*${parts.length}\r\n${parts.map((part) => `$${Buffer.byteLength(part)}\r\n${part}\r\n`).join('')}`;

export async function checkRedis(raw: string): Promise<RedisCheck> {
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
      error: 'This address only exists on your own machine. The shop backend runs on Google Cloud.',
    };
  }

  const port = Number(url.port || 6379);
  const username = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  const steps = [
    ...(password
      ? [username ? command('AUTH', username, password) : command('AUTH', password)]
      : []),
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
