import { NextRequest, NextResponse } from 'next/server';
import { pgQuery } from '@/lib/pg';
import { cacheGet, cacheSet, invalidateCaches } from '@/lib/redis';
import { idParamSchema } from '@/lib/validation/schemas';
import { isForeignKeyViolation, referenceConflict, referencedConflictMessage } from '@/lib/master-references';

// product.category stores the category name, so a name only orphans products once no other row carries it.
const categoryNameConflict = async (action: string, id: number, name: string) => {
  const sibling = await pgQuery('SELECT 1 FROM public.category WHERE category = $1 AND id <> $2 LIMIT 1', [name, id]);
  if (sibling.rows.length > 0) return null;
  return referenceConflict(action, [{ label: 'สินค้า', table: 'product', column: 'category', value: name }]);
};

// GET /api/categories/[id] - Get category by ID
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const idResult = idParamSchema.safeParse(await params);
    if (!idResult.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid category ID' },
        { status: 400 }
      );
    }
    const numericId = idResult.data.id;

    const cacheKey = `erp:categories:detail:${numericId}`;
    const cached = await cacheGet<any>(cacheKey);
    if (cached) {
      return NextResponse.json({
        success: true,
        data: cached
      });
    }

    const result = await pgQuery(
      'SELECT id, category_code, category, type, subtype, is_active FROM public.category WHERE id = $1 AND is_active = true LIMIT 1',
      [numericId]
    );
    const category = result.rows[0];

    if (!category) {
      return NextResponse.json(
        { success: false, error: 'Category not found' },
        { status: 404 }
      );
    }

    await cacheSet(cacheKey, category, 3600);

    return NextResponse.json({
      success: true,
      data: category
    });
  } catch (error) {
    console.error('Error fetching category:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch category' },
      { status: 500 }
    );
  }
}

// PUT /api/categories/[id] - Update category
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const idResult = idParamSchema.safeParse(await params);
    if (!idResult.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid category ID' },
        { status: 400 }
      );
    }
    const numericId = idResult.data.id;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { success: false, error: 'Invalid request body' },
        { status: 400 }
      );
    }
    const { category_code, category, type, subtype, is_active } = body;

    if (!category_code || !category || !type || !subtype) {
      return NextResponse.json(
        { success: false, error: 'Category code, category, type, and subtype are required' },
        { status: 400 }
      );
    }

    const existingResult = await pgQuery('SELECT id, category FROM public.category WHERE id = $1 LIMIT 1', [numericId]);
    const existing = existingResult.rows[0];
    if (!existing) {
      return NextResponse.json(
        { success: false, error: 'Category not found' },
        { status: 404 }
      );
    }

    const duplicateCode = await pgQuery('SELECT 1 FROM public.category WHERE category_code = $1 AND id <> $2 LIMIT 1', [category_code, numericId]);
    if (duplicateCode.rows.length > 0) {
      return NextResponse.json({ success: false, error: 'รหัสหมวดหมู่นี้ถูกใช้งานแล้ว' }, { status: 409 });
    }

    if (existing.category !== category) {
      const blocked = await categoryNameConflict('เปลี่ยนชื่อหมวดหมู่', numericId, existing.category);
      if (blocked) return blocked;
    }

    const updatedResult = await pgQuery(
      `UPDATE public.category
       SET category_code = $1, category = $2, type = $3, subtype = $4, is_active = $5
       WHERE id = $6
       RETURNING id, category_code, category, type, subtype, is_active`,
      [category_code, category, type, subtype, is_active ?? true, numericId]
    );

    await invalidateCaches();

    return NextResponse.json({
      success: true,
      data: updatedResult.rows[0],
      message: 'Category updated successfully'
    });
  } catch (error) {
    console.error('Error updating category:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to update category' },
      { status: 500 }
    );
  }
}

// DELETE /api/categories/[id] - Delete category
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const idResult = idParamSchema.safeParse(await params);
    if (!idResult.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid category ID' },
        { status: 400 }
      );
    }
    const numericId = idResult.data.id;

    const existingResult = await pgQuery('SELECT id, category FROM public.category WHERE id = $1 LIMIT 1', [numericId]);
    const existing = existingResult.rows[0];
    if (!existing) {
      return NextResponse.json(
        { success: false, error: 'Category not found' },
        { status: 404 }
      );
    }

    const blocked = await categoryNameConflict('ลบหมวดหมู่', numericId, existing.category);
    if (blocked) return blocked;

    await pgQuery('DELETE FROM public.category WHERE id = $1', [numericId]);

    await invalidateCaches();

    return NextResponse.json({
      success: true,
      message: 'Category deleted successfully'
    });
  } catch (error) {
    if (isForeignKeyViolation(error)) {
      return NextResponse.json({ success: false, error: referencedConflictMessage('ลบหมวดหมู่') }, { status: 409 });
    }
    console.error('Error deleting category:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to delete category' },
      { status: 500 }
    );
  }
}
