import { NextRequest, NextResponse } from 'next/server';
import { pgQuery } from '@/lib/pg';
import { cacheGet, cacheSet, invalidateCaches } from '@/lib/redis';
import { validateRequest } from '@/lib/validation/validate';
import { idParamSchema, updateDepartmentSchema } from '@/lib/validation/schemas';
import { isUniqueViolation } from '@/lib/db-errors';
import { isForeignKeyViolation, referenceConflict, referencedConflictMessage } from '@/lib/master-references';

const departmentCodeReference = (code: string | null) => ({
  label: 'แผนการใช้',
  table: 'usage_plan',
  column: 'requesting_dept_code',
  value: code,
});

// GET /api/departments/[id] - Get a specific department
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const idResult = idParamSchema.safeParse(await params);
    if (!idResult.success) {
      return NextResponse.json(
        { error: 'Invalid department ID' },
        { status: 400 }
      );
    }
    const numericId = idResult.data.id;

    const cacheKey = `erp:departments:detail:${numericId}`;
    const cached = await cacheGet<any>(cacheKey);
    if (cached) {
      return NextResponse.json(cached);
    }

    const result = await pgQuery('SELECT id, name, department_code, is_active FROM public.department WHERE id = $1 AND is_active = true LIMIT 1', [numericId]);
    const department = result.rows[0];

    if (!department) {
      return NextResponse.json(
        { error: 'Department not found' },
        { status: 404 }
      );
    }

    await cacheSet(cacheKey, department, 3600);

    return NextResponse.json(department);
  } catch (error) {
    console.error('Error fetching department:', error);
    return NextResponse.json(
      { error: 'Failed to fetch department' },
      { status: 500 }
    );
  }
}

// PUT /api/departments/[id] - Update a specific department
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const idResult = idParamSchema.safeParse(await params);
    if (!idResult.success) {
      return NextResponse.json(
        { error: 'Invalid department ID' },
        { status: 400 }
      );
    }
    const numericId = idResult.data.id;

    const body = await request.json();
    const validation = await validateRequest(updateDepartmentSchema, body);
    if (!validation.success) {
      return validation.error;
    }
    const { name, department_code: departmentCode, is_active: isActive } = validation.data;

    const existingResult = await pgQuery('SELECT id, department_code FROM public.department WHERE id = $1 LIMIT 1', [numericId]);
    const existing = existingResult.rows[0];

    if (!existing) {
      return NextResponse.json(
        { error: 'Department not found' },
        { status: 404 }
      );
    }

    if (existing.department_code && existing.department_code !== departmentCode.trim()) {
      const blocked = await referenceConflict('เปลี่ยนรหัสแผนก', [departmentCodeReference(existing.department_code)]);
      if (blocked) return blocked;
    }

    try {
      const updatedResult = await pgQuery(
        'UPDATE public.department SET name = $1, department_code = $2, is_active = $3 WHERE id = $4 RETURNING id, name, department_code, is_active',
        [name.trim(), departmentCode.trim(), isActive ?? true, numericId]
      );

      await invalidateCaches();
      return NextResponse.json(updatedResult.rows[0]);
    } catch (error) {
      if (isUniqueViolation(error)) {
        return NextResponse.json({ error: 'รหัสแผนกนี้ถูกใช้งานแล้ว' }, { status: 409 });
      }
      throw error;
    }
  } catch (error) {
    console.error('Error updating department:', error);
    return NextResponse.json(
      { error: 'Failed to update department' },
      { status: 500 }
    );
  }
}

// DELETE /api/departments/[id] - Delete a specific department
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const idResult = idParamSchema.safeParse(await params);
    if (!idResult.success) {
      return NextResponse.json(
        { error: 'Invalid department ID' },
        { status: 400 }
      );
    }
    const numericId = idResult.data.id;

    const existingResult = await pgQuery('SELECT id, department_code FROM public.department WHERE id = $1 LIMIT 1', [numericId]);
    const existing = existingResult.rows[0];

    if (!existing) {
      return NextResponse.json(
        { error: 'Department not found' },
        { status: 404 }
      );
    }

    const blocked = await referenceConflict('ลบแผนก', [
      departmentCodeReference(existing.department_code),
      { label: 'ใบเบิกจ่าย', table: 'inventory_issue', column: 'requesting_department_id', value: numericId },
      { label: 'ผู้ใช้งาน', table: 'users', column: 'department_id', value: numericId },
      { label: 'สินค้า (หน่วยงานจัดซื้อ)', table: 'product', column: 'purchase_department_id', value: numericId },
      { label: 'อนุมัติจัดซื้อ', table: 'purchase_approval_detail', column: 'purchase_department_id', value: numericId },
    ]);
    if (blocked) return blocked;

    await pgQuery('DELETE FROM public.department WHERE id = $1', [numericId]);
    await invalidateCaches();

    return NextResponse.json(
      { message: 'Department deleted successfully' },
      { status: 200 }
    );
  } catch (error) {
    if (isForeignKeyViolation(error)) {
      return NextResponse.json({ error: referencedConflictMessage('ลบแผนก') }, { status: 409 });
    }
    console.error('Error deleting department:', error);
    return NextResponse.json(
      { error: 'Failed to delete department' },
      { status: 500 }
    );
  }
}
