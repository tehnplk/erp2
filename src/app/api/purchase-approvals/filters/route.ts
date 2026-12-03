import { NextResponse } from 'next/server';
import { pgQuery } from '@/lib/pg';
import { cacheGet, cacheSet } from '@/lib/redis';
import { getDepartmentScope, keepCategories } from '@/lib/department-scope';

// A User's category filter lists only the categories in approvals its department purchases.
const scoped = async (filters: any) => {
  const scope = await getDepartmentScope();
  if (!scope) return filters;
  const result = await pgQuery<{ category: string }>(
    `SELECT DISTINCT p.category
     FROM public.purchase_approval_detail pad
     JOIN public.product p ON p.code = pad.product_code
     WHERE p.purchase_department_id = $1 AND p.category IS NOT NULL`,
    [scope.id]
  );
  return keepCategories(filters, result.rows.map((row) => row.category));
};

export async function GET() {
  try {
    const cacheKey = 'erp:purchase:approvals:filters:v5';
    const cached = await cacheGet<any>(cacheKey);
    if (cached) return NextResponse.json(await scoped(cached));

    const [categoryRowsResult, departmentsResult, budgetYearsResult, preparedByResult, approvedByResult, statusResult] = await Promise.all([
      pgQuery(
        `SELECT category, type, subtype
         FROM public.category
         WHERE is_active = true
         ORDER BY category ASC, type ASC, subtype ASC`
      ),
      pgQuery(`
        SELECT DISTINCT COALESCE(d.name, d.department_code) AS department
        FROM public.purchase_approval_detail pad
        INNER JOIN public.product p ON p.code = pad.product_code
        INNER JOIN public.department d ON d.id = p.purchase_department_id
        ORDER BY department ASC
      `),
      pgQuery(`
        SELECT DISTINCT pa.budget_year
        FROM public.purchase_approval pa
        WHERE pa.budget_year IS NOT NULL
        ORDER BY pa.budget_year ASC
      `),
      pgQuery('SELECT DISTINCT prepared_by FROM public.purchase_approval WHERE prepared_by IS NOT NULL ORDER BY prepared_by ASC'),
      pgQuery('SELECT DISTINCT approved_by FROM public.purchase_approval WHERE approved_by IS NOT NULL ORDER BY approved_by ASC'),
      pgQuery(`
        SELECT status
        FROM public.approval_doc_status
        WHERE is_active = true
        ORDER BY code ASC
      `),
    ]);

    const categoryRows = categoryRowsResult.rows;

    const result = {
      departments: departmentsResult.rows.map((item: any) => item.department).filter(Boolean),
      budget_years: budgetYearsResult.rows.map((item: any) => String(item.budget_year)).filter(Boolean),
      categories: Array.from(new Set(categoryRows.map((item: any) => item.category).filter(Boolean))),
      product_types: Array.from(new Set(categoryRows.map((item: any) => item.type).filter(Boolean))),
      product_subtypes: Array.from(new Set(categoryRows.map((item: any) => item.subtype).filter(Boolean))),
      category_options: categoryRows,
      prepared_by: preparedByResult.rows.map((item: any) => item.prepared_by).filter(Boolean),
      approved_by: approvedByResult.rows.map((item: any) => item.approved_by).filter(Boolean),
      status_options: statusResult.rows.map((item: any) => item.status).filter(Boolean)
    };

    await cacheSet(cacheKey, result, 3600);
    return NextResponse.json(await scoped(result));
  } catch (error) {
    console.error('Error fetching purchase approval filter options:', error);
    return NextResponse.json(
      { error: 'Failed to fetch filter options' },
      { status: 500 }
    );
  }
}
