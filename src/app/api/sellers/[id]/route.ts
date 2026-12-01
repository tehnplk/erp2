import { NextRequest } from 'next/server';
import { pgQuery } from '@/lib/pg';
import { apiSuccess, apiError, apiNotFound, apiConflict } from '@/lib/api-response';
import { invalidateCaches } from '@/lib/redis';
import { validateRequest } from '@/lib/validation/validate';
import { idParamSchema, updateSellerSchema } from '@/lib/validation/schemas';
import { isUniqueViolation } from '@/lib/db-errors';
import { isForeignKeyViolation, referenceConflict, referencedConflictMessage } from '@/lib/master-references';

const sellerCodeReference = (code: string) => ({ label: 'สินค้า', table: 'product', column: 'seller_code', value: code });

// GET /api/sellers/[id] - Get seller by ID
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const rawParams = await params;
    // Validate ID parameter
    const idValidation = await validateRequest(idParamSchema, rawParams);
    if (!idValidation.success) {
      return idValidation.error;
    }
    
    const { id } = idValidation.data;

    const result = await pgQuery(
      'SELECT id, code, prefix, name, business, address, phone, fax, mobile, COALESCE(category_code_sale, ARRAY[]::text[]) AS category_code_sale, is_active FROM public.seller WHERE id = $1 AND is_active = true LIMIT 1',
      [id]
    );
    const seller = result.rows[0];

    if (!seller) {
      return apiNotFound('Seller');
    }

    return apiSuccess(seller);
  } catch (error) {
    console.error('Error fetching seller:', error);
    return apiError('Failed to fetch seller');
  }
}

// PUT /api/sellers/[id] - Update seller
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const rawParams = await params;
    // Validate ID parameter
    const idValidation = await validateRequest(idParamSchema, rawParams);
    if (!idValidation.success) {
      return idValidation.error;
    }
    
    const { id } = idValidation.data;
    
    const body = await request.json();
    
    // Validate request body
    const validation = await validateRequest(updateSellerSchema, body);
    if (!validation.success) {
      return validation.error;
    }

    const existingResult = await pgQuery('SELECT id, code FROM public.seller WHERE id = $1 LIMIT 1', [id]);
    const existing = existingResult.rows[0];
    if (!existing) {
      return apiNotFound('Seller');
    }

    const { code } = validation.data;
    if (code !== undefined && code !== existing.code) {
      const duplicate = await pgQuery('SELECT 1 FROM public.seller WHERE code = $1 AND id <> $2 LIMIT 1', [code, id]);
      if (duplicate.rows.length > 0) {
        return apiConflict('Seller with this code already exists');
      }
      const blocked = await referenceConflict('เปลี่ยนรหัสผู้ขาย', [sellerCodeReference(existing.code)]);
      if (blocked) return blocked;
    }

    const columnMap: Record<string, string> = {
      code: 'code',
      prefix: 'prefix',
      name: 'name',
      business: 'business',
      address: 'address',
      phone: 'phone',
      fax: 'fax',
      mobile: 'mobile',
      category_code_sale: 'category_code_sale',
      is_active: 'is_active',
    };
    const assignments: string[] = [];
    const values: unknown[] = [];

    Object.entries(validation.data as Record<string, unknown>).forEach(([key, value]) => {
      const column = columnMap[key];
      if (!column) return;
      values.push(value ?? null);
      assignments.push(`${column} = $${values.length}`);
    });

    if (assignments.length === 0) {
      const unchangedResult = await pgQuery('SELECT id, code, prefix, name, business, address, phone, fax, mobile, COALESCE(category_code_sale, ARRAY[]::text[]) AS category_code_sale, is_active FROM public.seller WHERE id = $1 LIMIT 1', [id]);
      return apiSuccess(unchangedResult.rows[0], 'Seller updated successfully');
    }

    values.push(id);
    const updatedResult = await pgQuery(
      `UPDATE public.seller SET ${assignments.join(', ')} WHERE id = $${values.length}
       RETURNING id, code, prefix, name, business, address, phone, fax, mobile, COALESCE(category_code_sale, ARRAY[]::text[]) AS category_code_sale, is_active`,
      values
    );

    await invalidateCaches();

    return apiSuccess(updatedResult.rows[0], 'Seller updated successfully');
  } catch (error) {
    if (isUniqueViolation(error)) {
      return apiConflict('Seller with this code already exists');
    }
    console.error('Error updating seller:', error);
    return apiError('Failed to update seller');
  }
}

// DELETE /api/sellers/[id] - Delete seller
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const rawParams = await params;
    // Validate ID parameter
    const idValidation = await validateRequest(idParamSchema, rawParams);
    if (!idValidation.success) {
      return idValidation.error;
    }
    
    const { id } = idValidation.data;

    const existingResult = await pgQuery('SELECT id, code FROM public.seller WHERE id = $1 LIMIT 1', [id]);
    const existing = existingResult.rows[0];
    if (!existing) {
      return apiNotFound('Seller');
    }

    const blocked = await referenceConflict('ลบผู้ขาย', [
      sellerCodeReference(existing.code),
      { label: 'อนุมัติจัดซื้อ', table: 'purchase_approval', column: 'seller_id', value: id },
    ]);
    if (blocked) return blocked;

    await pgQuery('DELETE FROM public.seller WHERE id = $1', [id]);
    await invalidateCaches();

    return apiSuccess(null, 'Seller deleted successfully');
  } catch (error) {
    if (isForeignKeyViolation(error)) {
      return apiConflict(referencedConflictMessage('ลบผู้ขาย'));
    }
    console.error('Error deleting seller:', error);
    return apiError('Failed to delete seller');
  }
}
