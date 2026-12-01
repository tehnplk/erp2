import { auth } from '@/auth';
import { apiForbidden, apiUnauthorized } from '@/lib/api-response';

export const requireAdmin = async () => {
  const session = await auth();

  if (!session?.user) {
    return { response: apiUnauthorized('Login required') };
  }

  if (session.user.role !== 'Admin') {
    return { response: apiForbidden('Admin role required') };
  }

  return { session };
};
