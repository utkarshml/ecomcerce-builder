import { createHash, createHmac } from 'node:crypto';

/**
 * Just enough of the S3 API for the builder: check a bucket works, and put a public
 * file in it (the shop's logo). Requests are signed with AWS Signature Version 4,
 * which every S3-compatible store accepts (AWS, Cloudflare R2, Google Cloud Storage
 * with HMAC keys, Neon, MinIO…). The settings mirror what the backend's S3 file
 * module reads, so a bucket that passes here also works for product images.
 */

export interface BucketConfig {
  /** Empty for AWS S3 itself. */
  endpoint?: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Public base URL that files are served from, e.g. a CDN or the bucket's public address. */
  fileUrl: string;
  prefix?: string;
  forcePathStyle: boolean;
  /** True for stores that reject per-object ACLs (R2, GCS, Neon, AWS buckets without ACLs). */
  aclNone: boolean;
}

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const hmac = (key: Buffer | string, data: string) =>
  createHmac('sha256', key).update(data).digest();
const encodeSegment = (segment: string) =>
  encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );

function objectUrl(config: BucketConfig, key: string): URL {
  const path = key.split('/').map(encodeSegment).join('/');
  if (!config.endpoint)
    return new URL(`https://${config.bucket}.s3.${config.region}.amazonaws.com/${path}`);
  const endpoint = new URL(config.endpoint);
  const base = endpoint.pathname.replace(/\/+$/, '');
  return config.forcePathStyle
    ? new URL(`${endpoint.origin}${base}/${config.bucket}/${path}`)
    : new URL(`${endpoint.protocol}//${config.bucket}.${endpoint.host}${base}/${path}`);
}

async function signedFetch(
  config: BucketConfig,
  method: string,
  url: URL,
  options: { body?: Buffer; headers?: Record<string, string> } = {},
): Promise<Response> {
  const body = options.body ?? Buffer.alloc(0);
  const now = new Date();
  const amzDate = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = sha256(body);
  const headers: Record<string, string> = {
    host: url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...Object.fromEntries(
      Object.entries(options.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
    ),
  };
  const signedNames = Object.keys(headers).sort();
  const canonicalQuery = [...url.searchParams.entries()]
    .map(([name, value]) => [encodeSegment(name), encodeSegment(value)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join('&');
  const canonicalRequest = [
    method,
    url.pathname,
    canonicalQuery,
    signedNames.map((name) => `${name}:${headers[name].trim()}\n`).join(''),
    signedNames.join(';'),
    payloadHash,
  ].join('\n');
  const scope = `${day}/${config.region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\n');
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${config.secretAccessKey}`, day), config.region), 's3'),
    'aws4_request',
  );
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');

  const { host: _host, ...sent } = headers;
  return fetch(url, {
    method,
    headers: {
      ...sent,
      authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedNames.join(';')}, Signature=${signature}`,
    },
    body:
      method === 'GET' || method === 'HEAD' || method === 'DELETE'
        ? undefined
        : new Uint8Array(body),
    signal: AbortSignal.timeout(30_000),
  });
}

/** The S3 error code and message from an XML error body, when there is one. */
async function describeFailure(response: Response): Promise<string> {
  const text = await response.text().catch(() => '');
  const code = text.match(/<Code>([^<]+)<\/Code>/)?.[1];
  const message = text.match(/<Message>([^<]+)<\/Message>/)?.[1];
  if (code === 'SignatureDoesNotMatch')
    return 'The secret access key is wrong (the signature did not match).';
  if (code === 'InvalidAccessKeyId')
    return 'The access key id is not known to this storage service.';
  if (code === 'NoSuchBucket') return 'That bucket does not exist on this storage service.';
  if (code === 'AccessDenied') return 'These keys are not allowed to write to the bucket.';
  return `${response.status} ${code ?? response.statusText}${message ? `: ${message}` : ''}`;
}

export const publicUrl = (config: BucketConfig, key: string) =>
  `${config.fileUrl.replace(/\/+$/, '')}/${key}`;

/** Uploads a file the way the backend does (public unless the store forbids ACLs) and returns its public URL. */
export async function putPublicFile(
  config: BucketConfig,
  key: string,
  body: Buffer,
  contentType: string,
): Promise<string> {
  const fullKey = `${config.prefix ?? ''}${key}`;
  const response = await signedFetch(config, 'PUT', objectUrl(config, fullKey), {
    body,
    headers: {
      'content-type': contentType,
      'cache-control': 'public, max-age=31536000, immutable',
      ...(config.aclNone ? {} : { 'x-amz-acl': 'public-read' }),
    },
  });
  if (!response.ok)
    throw new Error(`The file could not be uploaded: ${await describeFailure(response)}`);
  return publicUrl(config, fullKey);
}

/** Removes a file written with putPublicFile (same key). Failures are ignored: this only tidies up. */
export async function deleteFile(config: BucketConfig, key: string): Promise<void> {
  await signedFetch(config, 'DELETE', objectUrl(config, `${config.prefix ?? ''}${key}`))
    .then((response) => response.body?.cancel())
    .catch(() => undefined);
}

export interface BucketCheck {
  ok: boolean;
  error?: string;
  /** Present when the file was written but could not be read back from the public URL. */
  warning?: string;
}

/**
 * Writes a small file, reads it back from the public file URL, and deletes it. That is
 * what product images and the logo will need: write access and public read access.
 */
export async function checkBucket(config: BucketConfig): Promise<BucketCheck> {
  const key = `${config.prefix ?? ''}.builder-check-${Date.now()}.txt`;
  let url: URL;
  try {
    url = objectUrl(config, key);
  } catch {
    return { ok: false, error: 'The endpoint is not a valid URL.' };
  }
  try {
    const put = await signedFetch(config, 'PUT', url, {
      body: Buffer.from('builder connection check\n'),
      headers: {
        'content-type': 'text/plain',
        ...(config.aclNone ? {} : { 'x-amz-acl': 'public-read' }),
      },
    });
    if (!put.ok) {
      const reason = await describeFailure(put);
      return {
        ok: false,
        error: /AccessControlListNotSupported|ACL/i.test(reason)
          ? `${reason} This store does not accept per-file permissions: tick "Bucket rejects ACLs".`
          : reason,
      };
    }
    let warning: string | undefined;
    try {
      const read = await fetch(publicUrl(config, key), { signal: AbortSignal.timeout(15_000) });
      if (!read.ok) {
        warning = `Files can be written, but ${publicUrl(config, key)} answered ${read.status}. Check the public file URL and that the bucket allows public reads, or images will not show.`;
      }
    } catch {
      warning =
        'Files can be written, but the public file URL could not be reached. Check it, or images will not show.';
    }
    await signedFetch(config, 'DELETE', url).catch(() => undefined);
    return { ok: true, warning };
  } catch (error) {
    const message = (error as Error).message;
    return {
      ok: false,
      error: /fetch failed|ENOTFOUND|timeout/i.test(message)
        ? 'The storage endpoint could not be reached.'
        : message,
    };
  }
}
