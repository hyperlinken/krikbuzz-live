import { createHash, randomBytes } from 'node:crypto';
import type { PublicUser, Role } from '@krikbuzz/contracts';
import { hash, verify } from '@node-rs/argon2';
import type { Pool, Queryable } from '../db/pool.ts';
import { withTransaction } from '../db/pool.ts';
import { ApiError } from '../http/errors.ts';

const HOUR = 3600;
const LIFETIME = { access: 24 * HOUR, refresh: 30 * 24 * HOUR } as const;
type SessionKind = keyof typeof LIFETIME;

/** Argon2id at the OWASP baseline of 19 MiB and two passes. It runs off the event loop. */
const ARGON = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;
let decoy: Promise<string> | null = null;

export const hashPassword = (password: string): Promise<string> => hash(password, ARGON);

const digest = (token: string): Buffer => createHash('sha256').update(token).digest();

async function openSession(db: Queryable, userId: string, kind: SessionKind): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO sessions (token_digest, user_id, kind, expires_at)
     VALUES ($1, $2, $3, now() + $4 * interval '1 second')`,
    [digest(token), userId, kind, LIFETIME[kind]],
  );
  return token;
}

export interface SignedIn {
  user: PublicUser;
  token: string;
  /** Goes into an HttpOnly cookie so that a reload does not sign the fan out. */
  refreshToken: string;
}

const signIn = async (db: Queryable, user: PublicUser): Promise<SignedIn> => ({
  user,
  token: await openSession(db, user.id, 'access'),
  refreshToken: await openSession(db, user.id, 'refresh'),
});

/** Creates an account. The role is a parameter for the admin CLI and is never read from HTTP. */
export async function createUser(
  db: Queryable,
  input: { email: string; password: string; name: string },
  role: Role = 'fan',
): Promise<PublicUser> {
  const { rows } = await db.query<PublicUser>(
    `INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING RETURNING id, email, name, role`,
    [input.email, input.name, await hashPassword(input.password), role],
  );
  const user = rows[0];
  if (!user) throw new ApiError('EMAIL_TAKEN', 'An account with this email already exists.');
  return user;
}

export function signup(
  pool: Pool,
  input: { email: string; password: string; name: string },
): Promise<SignedIn> {
  return withTransaction(pool, async (client) => signIn(client, await createUser(client, input)));
}

export async function login(
  pool: Pool,
  input: { email: string; password: string },
): Promise<SignedIn> {
  const { rows } = await pool.query<PublicUser & { password_hash: string }>(
    'SELECT id, email, name, role, password_hash FROM users WHERE email = $1',
    [input.email],
  );
  const found = rows[0];
  // An unknown email costs the same time as a wrong password, so timing reveals nothing.
  decoy ??= hashPassword(randomBytes(16).toString('hex'));
  const matches = await verify(found?.password_hash ?? (await decoy), input.password);
  if (!found || !matches) {
    throw new ApiError('INVALID_CREDENTIALS', 'That email and password do not match.');
  }
  const { password_hash: _, ...user } = found;
  return signIn(pool, user);
}

/** Looks the token up on every call, so a revoked session or changed role applies at once. */
export async function findUser(
  db: Queryable,
  token: string,
  kind: SessionKind = 'access',
): Promise<PublicUser | null> {
  const { rows } = await db.query<PublicUser>(
    `SELECT u.id, u.email, u.name, u.role
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_digest = $1 AND s.kind = $2 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [digest(token), kind],
  );
  return rows[0] ?? null;
}

/** Trades the browser's cookie for a new access token. */
export async function renew(
  pool: Pool,
  refreshToken: string,
): Promise<{ user: PublicUser; token: string } | null> {
  const user = await findUser(pool, refreshToken, 'refresh');
  return user && { user, token: await openSession(pool, user.id, 'access') };
}

export async function revoke(db: Queryable, tokens: string[]): Promise<void> {
  await db.query(
    'UPDATE sessions SET revoked_at = now() WHERE token_digest = ANY($1) AND revoked_at IS NULL',
    [tokens.map(digest)],
  );
}
