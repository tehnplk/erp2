import { NextResponse } from 'next/server';
import { pgQuery } from '@/lib/pg';
import { cacheGet, cacheSet } from '@/lib/redis';
import { getDepartmentScope, keepCategories } from '@/lib/department-scope';

// A User's category filter lists only the categories its department has usage plans in.
const scoped = async (filters: any) => {
  const scope = await getDepartmentScope();
  if (!scope) return filters;
  const result = await pgQuery<{ category: string }>(
    `SELECT DISTINCT p.category
     FROM public.usage_plan up
     JOIN public.product p ON p.code = up.product_code
     WHERE up.requesting_dept_code = $1 AND p.category IS NOT NULL`,
    [scope.code]
  );
  return keepCategories(filters, result.rows.map((row) => row.category));
};

export async function GET() {
  try {
    const usage_plan_filters_cache_key = 'erp:usage_plans:filters:v2';
    const cached_usage_plan_filters = await cacheGet<any>(usage_plan_filters_cache_key);
    if (cached_usage_plan_filters) {
      return NextResponse.json(await scoped(cached_usage_plan_filters));
    }

    const [categoryRowsResult, departmentRowsResult, budgetYearRowsResult] = await Promise.all([
      pgQuery(
        `SELECT category, type, subtype
         FROM public.category
         WHERE is_active = true
         ORDER BY category ASC, type ASC, subtype ASC`
      ),
      pgQuery('SELECT department_code FROM public.department WHERE is_active = true AND department_code IS NOT NULL ORDER BY department_code ASC'),
      pgQuery('SELECT DISTINCT budget_year FROM public.usage_plan WHERE budget_year IS NOT NULL ORDER BY budget_year DESC')
    ]);

    const category_rows = categoryRowsResult.rows;

    const categories = Array.from(new Set(category_rows.map((item: any) => item.category).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    const types = Array.from(new Set(category_rows.map((item: any) => item.type).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    const subtypes = Array.from(new Set(category_rows.map((item: any) => item.subtype).filter(Boolean))).sort((a, b) => a.localeCompare(b));

    const usage_plan_filters = {
      categories,
      types,
      subtypes,
      category_options: category_rows,
      departments: departmentRowsResult.rows.map((department: any) => department.department_code).filter(Boolean).sort((a: string, b: string) => a.localeCompare(b)),
      budget_years: budgetYearRowsResult.rows.map((budget_year: any) => budget_year.budget_year).filter((value: number | null) => value !== null)
    };

    await cacheSet(usage_plan_filters_cache_key, usage_plan_filters, 3600);

    return NextResponse.json(await scoped(usage_plan_filters));
  } catch (error) {
    console.error('Error fetching usage_plan filter options:', error);
    return NextResponse.json(
      { error: 'Failed to fetch filter options' },
      { status: 500 }
    );
  }
}
