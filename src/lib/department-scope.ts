import { auth } from '@/auth';
import { canActOnAnyDepartment } from '@/lib/access-control';
import { pgQuery } from '@/lib/pg';

export type DepartmentScope = { id: number; code: string; name: string };

// A user without a department is scoped to one that matches no row.
const NO_DEPARTMENT: DepartmentScope = { id: -1, code: '__no_department__', name: '__no_department__' };

// The one department a User sees in list views. Admin and Manager get null: every department.
export async function getDepartmentScope(): Promise<DepartmentScope | null> {
  const session = await auth();
  if (canActOnAnyDepartment(session?.user?.role)) return null;

  const departmentId = session?.user?.departmentId;
  if (!departmentId) return NO_DEPARTMENT;

  const result = await pgQuery<{ department_code: string | null; name: string | null }>(
    'SELECT department_code, name FROM public.department WHERE id = $1 LIMIT 1',
    [departmentId]
  );
  const row = result.rows[0];
  if (!row) return NO_DEPARTMENT;
  return { id: departmentId, code: row.department_code ?? NO_DEPARTMENT.code, name: row.name ?? NO_DEPARTMENT.name };
}

// ponytail: fixed map from the Dec 2026 change request (Modify_WTHERP_webapp); move it to a table if warehouses change.
const WAREHOUSE_DEPARTMENT_CODE_BY_CATEGORY: Record<string, string> = {
  'ยา': '0004',
  'วัสดุการแพทย์': '0011',
  'วัสดุทันตกรรม': '0003',
  'วัสดุเภสัชกรรม': '0004',
  'วัสดุวิทยาศาสตร์การแพทย์': '0002',
  'วัสดุใช้ไป': '0001',
  'ค่าสาธารณูปโภค': '0001',
  'ค่าใช้สอย': '0001',
  'ครุภัณฑ์ต่ำกว่าเกณฑ์': '0001',
  'ครุภัณฑ์และสิ่งก่อสร้าง': '0001',
};

// The product categories whose warehouse the department runs.
export const warehouseCategoriesOf = (scope: DepartmentScope) =>
  Object.entries(WAREHOUSE_DEPARTMENT_CODE_BY_CATEGORY)
    .filter(([, departmentCode]) => departmentCode === scope.code)
    .map(([category]) => category);

type CategoryFilters = { categories?: unknown[]; category_options?: Array<{ category?: string | null }> };

// Narrows a filters payload to the categories a scoped user actually has rows in.
export const keepCategories = <T extends CategoryFilters>(filters: T, allowed: Iterable<string>): T => {
  const allowedSet = new Set(allowed);
  return {
    ...filters,
    categories: filters.categories?.filter((category) => allowedSet.has(String(category))),
    category_options: filters.category_options?.filter((option) => allowedSet.has(option.category ?? '')),
  };
};
