import { apiConflict, apiError, apiSuccess } from '@/lib/api-response';
import { requireAdmin } from '@/lib/require-admin';
import { pgQuery } from '@/lib/pg';
import { invalidateCaches } from '@/lib/redis';
import { DuplicateUserProviderIdError, createUserRecord, listUserRecords } from '@/lib/user-management';
import { hashPassword } from '@/lib/password';
import { validateRequest } from '@/lib/validation/validate';
import { createUserSchema } from '@/lib/validation/schemas';

export const runtime = 'nodejs';

export async function GET() {
  const admin = await requireAdmin();
  if ('response' in admin) return admin.response;

  try {
    const users = await listUserRecords(pgQuery);
    return apiSuccess(users, undefined, users.length);
  } catch (error) {
    console.error('Error fetching users:', error);
    return apiError('Failed to fetch users');
  }
}

export async function POST(request: Request) {
  const admin = await requireAdmin();
  if ('response' in admin) return admin.response;

  try {
    const body = await request.json();
    const validation = await validateRequest(createUserSchema, body);
    if (!validation.success) {
      return validation.error;
    }

    const user = await createUserRecord(validation.data, {
      query: pgQuery,
      hashPassword,
    });
    await invalidateCaches();

    return apiSuccess(user, 'User created successfully', undefined, 201);
  } catch (error) {
    if (error instanceof DuplicateUserProviderIdError) {
      return apiConflict('Username is already used');
    }

    console.error('Error creating user:', error);
    return apiError('Failed to create user');
  }
}
