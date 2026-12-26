import type { PublicUser, Role } from '@krikbuzz/contracts';
import type { Request } from 'express';
import type { Queryable } from '../db/pool.ts';
import { ApiError } from '../http/errors.ts';
import { findUser } from './accounts.ts';

export function bearerToken(request: Request): string | null {
  const [scheme, token] = (request.get('authorization') ?? '').split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}

/** The signed-in user, or a 401. Asking for a role the user does not have is a 403. */
export async function requireUser(
  db: Queryable,
  request: Request,
  role: Role = 'fan',
): Promise<PublicUser> {
  const token = bearerToken(request);
  const user = token ? await findUser(db, token) : null;
  if (!user) throw new ApiError('UNAUTHENTICATED', 'Sign in to do that.');
  if (role === 'admin' && user.role !== 'admin') {
    throw new ApiError('FORBIDDEN', 'Only an admin can do that.');
  }
  return user;
}
