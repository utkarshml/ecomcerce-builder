import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { query } from './db';
import { randomToken, sha256 } from './crypto';
import { optionalEnv } from './settings';

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keyLength: number,
) => Promise<Buffer>;

const SESSION_COOKIE = 'builder_session';
const SESSION_DAYS = 30;

export interface User {
  id: string;
  email: string;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, hashHex] = stored.split(':');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(actual, expected);
}

/**
 * The builder is a team tool, so accounts are limited to the team. BUILDER_TEAM_EMAILS
 * lists who may sign up: full addresses and/or whole domains written as `@example.com`.
 * Without the list, sign-up is open in development and closed in production.
 * Returns why this address may not sign up, or null when it may.
 */
export function signupProblem(email: string): string | null {
  const list = (optionalEnv('BUILDER_TEAM_EMAILS') ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (list.length === 0) {
    return process.env.NODE_ENV === 'production'
      ? 'Sign-up is closed. Set BUILDER_TEAM_EMAILS to the team members who may create an account.'
      : null;
  }
  const address = email.toLowerCase();
  const allowed = list.some((entry) =>
    entry.startsWith('@') ? address.endsWith(entry) : address === entry,
  );
  return allowed
    ? null
    : 'This email address is not on the team list. Ask whoever runs the builder to add it.';
}

export async function createUser(email: string, password: string): Promise<User | null> {
  const rows = await query<User>(
    `insert into builder_users (email, password_hash) values ($1, $2)
     on conflict (email) do nothing returning id, email`,
    [email.toLowerCase(), await hashPassword(password)],
  );
  return rows[0] ?? null;
}

export async function findUserByCredentials(email: string, password: string): Promise<User | null> {
  const rows = await query<User & { password_hash: string }>(
    'select id, email, password_hash from builder_users where email = $1',
    [email.toLowerCase()],
  );
  const user = rows[0];
  if (!user || !(await verifyPassword(password, user.password_hash))) return null;
  return { id: user.id, email: user.email };
}

/** Only the token's hash is stored, so a database leak does not expose live sessions. */
export async function startSession(userId: string): Promise<void> {
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await query(
    'insert into builder_sessions (token_hash, user_id, expires_at) values ($1, $2, $3)',
    [sha256(token), userId, expires],
  );

  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires,
  });
}

export async function endSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    await query('delete from builder_sessions where token_hash = $1', [sha256(token)]);
  }
  jar.delete(SESSION_COOKIE);
}

export async function getCurrentUser(): Promise<User | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const rows = await query<User>(
    `select u.id, u.email from builder_sessions s join builder_users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now()`,
    [sha256(token)],
  );
  return rows[0] ?? null;
}

/** For pages: send signed-out visitors to the login page. */
export async function requireUser(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  return user;
}
