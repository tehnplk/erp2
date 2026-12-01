import { pgQuery } from '@/lib/pg';
import type { UserRole } from '@/lib/access-control';

export type AuthUserRecord = {
  id: string;
  provider_id: string;
  name: string | null;
  password_hash: string;
  role: UserRole;
  department_id: number | null;
  is_department_owner: boolean;
};

export const getActiveUserByProviderId = async (providerId: string) => {
  const result = await pgQuery<AuthUserRecord>(
    `SELECT
       u.id::text AS id,
       u.provider_id,
       u.name,
       u.password_hash,
       ur.role AS role,
       u.department_id,
       u.is_department_owner
     FROM public.users u
     JOIN public.user_role ur ON ur.id = u.user_role_id
     WHERE u.provider_id = $1
       AND u.is_active = true
     LIMIT 1`,
    [providerId.trim()]
  );

  return result.rows[0] ?? null;
};

const ACCESS_USER_TTL_MS = 60_000;
const accessUserCache = new Map<string, { user: AuthUserRecord | null; expiresAt: number }>();

// Role, department and is_active as they are now, not as they were when the JWT was issued.
export const getCurrentAuthUser = async (providerId: string) => {
  const cached = accessUserCache.get(providerId);
  if (cached && cached.expiresAt > Date.now()) return cached.user;

  const user = await getActiveUserByProviderId(providerId);
  accessUserCache.set(providerId, { user, expiresAt: Date.now() + ACCESS_USER_TTL_MS });
  return user;
};

export const touchUserLastLogin = async (userId: string) => {
  await pgQuery('UPDATE public.users SET last_login_at = now() WHERE id = $1', [userId]);
};
