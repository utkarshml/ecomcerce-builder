import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { requireEnv } from './settings';

let cachedKey: Buffer | undefined;

function key(): Buffer {
  if (!cachedKey) {
    const secret = requireEnv('BUILDER_SECRET');
    if (secret.length < 32) {
      throw new Error('BUILDER_SECRET must be at least 32 characters.');
    }
    cachedKey = scryptSync(secret, 'framework-builder', 32);
  }
  return cachedKey;
}

/** AES-256-GCM. Output is base64url of iv (12 bytes) + auth tag (16 bytes) + ciphertext. */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

export function decrypt(encrypted: string): string {
  const raw = Buffer.from(encrypted, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');
