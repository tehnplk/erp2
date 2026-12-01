import { NextRequest } from 'next/server';
import { pgQuery } from '@/lib/pg';
import { apiSuccess, apiError, apiNotFound, apiConflict } from '@/lib/api-response';
import { invalidateCaches } from '@/lib/redis';
import { validateRequest } from '@/lib/validation/validate';
import { idParamSchema, updateProductSchema } from '@/lib/validation/schemas';
import { isUniqueViolation } from '@/lib/db-errors';
import { isForeignKeyViolation, referenceConflict, referencedConflictMessage } from '@/lib/master-references';

const productCodeReferences = (code: string) => [
  { label: 'แผนการใช้', table: 'usage_plan', column: 'product_code', value: code },
  { label: 'อนุมัติจัดซื้อ', table: 'purchase_approval_detail', column: 'product_code', value: code },
];

const productColumns = `id, code, category, name, type, subtype, unit, purchase_department_id, cost_price::float8 AS cost_price, sell_price::float8 AS sell_price, stock_balance, stock_value::float8 AS stock_value, seller_code, image, flag_activate, admin_note, is_active, allow_in_plan, allow_out_of_plan`;
const productSelect = `SELECT ${productColumns} FROM public.product`;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const rawParams = await params;
    const idValidation = await validateRequest(idParamSchema, rawParams);
    if (!idValidation.success) {
      return idValidation.error;
    }

    const { id } = idValidation.data;
    const productResult = await pgQuery(`${productSelect} WHERE is_active = true AND id = $1 LIMIT 1`, [id]);
    const product = productResult.rows[0];

    if (!product) {
      return apiNotFound('Product');
    }

    return apiSuccess(product);
  } catch (error) {
    console.error('Error fetching product:', error);
    return apiError('Failed to fetch product');
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const rawParams = await params;
    const idValidation = await validateRequest(idParamSchema, rawParams);
    if (!idValidation.success) {
      return idValidation.error;
    }

    const { id } = idValidation.data;
    const body = await request.json();
    const validation = await validateRequest(updateProductSchema, body);
    if (!validation.success) {
      return validation.error;
    }

    const existingProductResult = await pgQuery(`SELECT id, code FROM public.product WHERE id = $1 LIMIT 1`, [id]);
    const existingProduct = existingProductResult.rows[0];
    if (!existingProduct) {
      return apiNotFound('Product');
    }

    const { code } = validation.data as any;
    if (code && code !== existingProduct.code) {
      const duplicateCodeResult = await pgQuery(`SELECT id FROM public.product WHERE code = $1 LIMIT 1`, [code]);
      if (duplicateCodeResult.rows.length > 0) {
        return apiConflict('Product with this code already exists');
      }
      const blocked = await referenceConflict('เปลี่ยนรหัสสินค้า', productCodeReferences(existingProduct.code));
      if (blocked) return blocked;
    }

    const columnMap: Record<string, string> = {
      code: 'code',
      category: 'category',
      name: 'name',
      type: 'type',
      subtype: 'subtype',
      unit: 'unit',
      purchase_department_id: 'purchase_department_id',
      cost_price: 'cost_price',
      sell_price: 'sell_price',
      stock_balance: 'stock_balance',
      stock_value: 'stock_value',
      seller_code: 'seller_code',
      image: 'image',
      admin_note: 'admin_note',
      is_active: 'is_active',
      allow_in_plan: 'allow_in_plan',
      allow_out_of_plan: 'allow_out_of_plan',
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
      const unchangedResult = await pgQuery(`${productSelect} WHERE id = $1 LIMIT 1`, [id]);
      return apiSuccess(unchangedResult.rows[0], 'Product updated successfully');
    }

    values.push(id);
    const result = await pgQuery(
      `UPDATE public.product SET ${assignments.join(', ')} WHERE id = $${values.length} RETURNING ${productColumns}`,
      values
    );

    await invalidateCaches();

    return apiSuccess(result.rows[0], 'Product updated successfully');
  } catch (error) {
    if (isUniqueViolation(error)) {
      return apiConflict('Product with this code already exists');
    }
    if (isForeignKeyViolation(error)) {
      return apiConflict(referencedConflictMessage('แก้ไขสินค้า'));
    }
    console.error('Error updating product:', error);
    return apiError('Failed to update product');
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const rawParams = await params;
    const idValidation = await validateRequest(idParamSchema, rawParams);
    if (!idValidation.success) {
      return idValidation.error;
    }

    const { id } = idValidation.data;
    const productResult = await pgQuery(`SELECT id, code FROM public.product WHERE id = $1 LIMIT 1`, [id]);
    const product = productResult.rows[0];
    if (!product) {
      return apiNotFound('Product');
    }

    const blocked = await referenceConflict('ลบสินค้า', [
      ...productCodeReferences(product.code),
      { label: 'คลังสินค้า', table: 'inventory_stock_lot', column: 'product_id', value: id },
      { label: 'ใบรับเข้าคลัง', table: 'inventory_receipt_item', column: 'product_id', value: id },
    ]);
    if (blocked) return blocked;

    await pgQuery(`DELETE FROM public.product WHERE id = $1`, [id]);
    await invalidateCaches();
    return apiSuccess(null, 'Product deleted successfully');
  } catch (error) {
    if (isForeignKeyViolation(error)) {
      return apiConflict(referencedConflictMessage('ลบสินค้า'));
    }
    console.error('Error deleting product:', error);
    return apiError('Failed to delete product');
  }
}
