import { NextRequest } from 'next/server';
import { apiError, apiSuccess } from '@/lib/api-response';
import { getDepartmentScope, warehouseCategoriesOf } from '@/lib/department-scope';
import { pgQuery } from '@/lib/pg';
import { receivableProductSql } from '@/lib/usage-plan';
import { inventoryProductSearchQuerySchema } from '@/lib/validation/schemas';
import { validateQuery } from '@/lib/validation/validate';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const queryValidation = validateQuery(inventoryProductSearchQuerySchema, searchParams);
    if (!queryValidation.success) {
      return queryValidation.error;
    }

    const { q, limit = 20 } = queryValidation.data;
    const term = q.trim();
    // A User receives only into the warehouse its department runs.
    const scope = await getDepartmentScope();

    const result = await pgQuery<{
      id: number;
      code: string;
      name: string;
      unit: string | null;
      cost_price: number | null;
    }>(
      // Exact and prefix matches first: a short term such as "Cr" also hits a thousand names that merely contain it.
      `SELECT id, code, name, unit, cost_price::float8
       FROM public.product product
       WHERE ${receivableProductSql('product')}
         AND (code ILIKE '%' || $1 || '%' OR name ILIKE '%' || $1 || '%')
         AND ($3::text[] IS NULL OR category = ANY($3::text[]))
       ORDER BY
         (lower(name) = lower($1) OR lower(code) = lower($1)) DESC,
         (name ILIKE $1 || '%' OR code ILIKE $1 || '%') DESC,
         code ASC
       LIMIT $2`,
      [term, limit, scope ? warehouseCategoriesOf(scope) : null]
    );

    return apiSuccess(result.rows);
  } catch (error) {
    console.error('Error searching product:', error);
    return apiError('Failed to search product');
  }
}
