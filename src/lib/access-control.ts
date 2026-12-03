export type PermissionAction = 'view' | 'create' | 'edit' | 'delete';
export type UserRole = 'Admin' | 'Manager' | 'User';
export type PermissionModule =
  | '/categories'
  | '/products'
  | '/sellers'
  | '/departments'
  | '/usage-plans'
  | '/purchase-plans'
  | '/purchase-approvals'
  | '/inventory';

export type AccessUser = {
  role?: string | null;
  departmentId?: number | null;
};

const permissionModules: PermissionModule[] = [
  '/inventory',
  '/purchase-approvals',
  '/purchase-plans',
  '/usage-plans',
  '/departments',
  '/categories',
  '/products',
  '/sellers',
];

const rolePermissions: Record<UserRole, PermissionAction[]> = {
  Admin: ['view', 'create', 'edit', 'delete'],
  Manager: ['view', 'create', 'edit'],
  User: ['view'],
};

const departmentMatchPermissions: Partial<Record<PermissionModule, PermissionAction[]>> = {
  '/usage-plans': ['view', 'edit'],
  '/purchase-plans': ['view', 'create', 'edit'],
  '/purchase-approvals': ['view', 'create', 'edit'],
  '/inventory': ['view', 'create', 'edit'],
};

// Master data under ตั้งค่า: everyone reads it, only Admin changes it.
const adminOnlyWriteModules = new Set<PermissionModule>(['/categories', '/products', '/sellers', '/departments']);

const normalizePath = (pathname: string) => {
  const [pathOnly] = pathname.split('?');
  const withoutApi = pathOnly.startsWith('/api/') ? pathOnly.slice('/api'.length) : pathOnly;
  return withoutApi.replace(/\/+$/, '') || '/';
};

export const getActionForMethod = (method: string): PermissionAction | null => {
  switch (method.toUpperCase()) {
    case 'GET':
    case 'HEAD':
    case 'OPTIONS':
      return 'view';
    case 'POST':
      return 'create';
    case 'PUT':
    case 'PATCH':
      return 'edit';
    case 'DELETE':
      return 'delete';
    default:
      return null;
  }
};

export const resolvePermissionModule = (pathname: string): PermissionModule | null => {
  const normalized = normalizePath(pathname);
  return permissionModules.find((modulePath) => normalized === modulePath || normalized.startsWith(`${modulePath}/`)) ?? null;
};

const isUserRole = (role: string | null | undefined): role is UserRole =>
  role === 'Admin' || role === 'Manager' || role === 'User';

export const canAccess = (user: AccessUser | null | undefined, pathname: string, method: string) => {
  const action = getActionForMethod(method);
  const modulePath = resolvePermissionModule(pathname);
  if (!action || !modulePath || !user) return false;
  if (adminOnlyWriteModules.has(modulePath) && action !== 'view') return user.role === 'Admin';

  const normalizedRole = isUserRole(user.role) ? user.role : null;
  if (normalizedRole && rolePermissions[normalizedRole].includes(action)) {
    return true;
  }

  const matchedDepartmentPermissions = departmentMatchPermissions[modulePath] ?? [];
  return Boolean(user.departmentId && matchedDepartmentPermissions.includes(action));
};

export type AccessDecision = 'allow' | 'login' | 'forbid';

const publicPathPrefixes = ['/api/auth', '/api/sys-setting/public', '/login'];
const adminOnlyPathPrefixes = ['/admin/users', '/api/users', '/agent', '/api/agent', '/chat', '/api/chat', '/gemini', '/api/gemini'];
// Everyone signed in reads system settings; only Admin changes them.
const adminOnlyWritePathPrefixes = ['/api/sys-setting'];

const matchesPrefix = (pathname: string, prefixes: string[]) =>
  prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

export const decideAccess = (
  user: AccessUser | null | undefined,
  pathname: string,
  method: string
): AccessDecision => {
  if (matchesPrefix(pathname, publicPathPrefixes)) return 'allow';
  if (!user) return 'login';
  if (matchesPrefix(pathname, adminOnlyPathPrefixes) && user.role !== 'Admin') return 'forbid';
  if (
    matchesPrefix(pathname, adminOnlyWritePathPrefixes) &&
    getActionForMethod(method) !== 'view' &&
    user.role !== 'Admin'
  ) {
    return 'forbid';
  }
  if (resolvePermissionModule(pathname) && !canAccess(user, pathname, method)) return 'forbid';
  return 'allow';
};

export type DepartmentScopedUser = {
  role?: string | null;
  departmentCode?: string | null;
};

export const canActOnAnyDepartment = (role: string | null | undefined) => role === 'Admin' || role === 'Manager';

export const canActOnDepartment = (
  user: DepartmentScopedUser | null | undefined,
  rowDepartmentCode: string | null | undefined
) => {
  if (!user) return false;
  if (canActOnAnyDepartment(user.role)) return true;

  const ownCode = user.departmentCode?.trim();
  return Boolean(ownCode) && ownCode === rowDepartmentCode?.trim();
};

export const getAllowedActions = (user: AccessUser | null | undefined, modulePath: PermissionModule) => {
  if (!user) return [];

  const actions = new Set<PermissionAction>();
  if (isUserRole(user.role)) {
    rolePermissions[user.role].forEach((action) => actions.add(action));
  }
  if (user.departmentId) {
    departmentMatchPermissions[modulePath]?.forEach((action) => actions.add(action));
  }
  if (adminOnlyWriteModules.has(modulePath) && user.role !== 'Admin') return actions.has('view') ? ['view'] : [];

  return Array.from(actions);
};
