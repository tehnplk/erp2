import { NextRequest, NextResponse } from 'next/server';
import type { QueryResult } from 'pg';
import { pgPool, pgQuery } from '@/lib/pg';
import { validateQuery, validateRequest } from '@/lib/validation/validate';
import { usage_plan_query_schema, create_usage_plan_schema } from '@/lib/validation/schemas';
import { getConfiguredBudgetYear } from '@/lib/budget-year';
import { normalizePurchasePlanFlag, purchasePlanFlagSql } from '@/lib/purchase-plan';
import { invalidateCaches } from '@/lib/redis';
import {
  USAGE_PLAN_COLUMNS_SQL,
  USAGE_PLAN_FROM_SQL,
  USAGE_PLAN_LIMIT_MESSAGE,
  checkPlannableProducts,
  claimUsagePlanSequence,
} from '@/lib/usage-plan';
import { forbidOtherDepartment, requireUsagePlanActor } from '@/lib/usage-plan-server';
import { getDepartmentScope } from '@/lib/department-scope';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);

    const queryValidation = validateQuery(usage_plan_query_schema, searchParams);
    if (!queryValidation.success) {
      return queryValidation.error;
    }

    const {
      product_code,
      requesting_dept_code,
      plan_flag,
      budget_year,
      category,
      type,
      order_by,
      sort_order,
      page: validatedPage,
      page_size: validatedPageSize,
    } = queryValidation.data as any;
    const scope = await getDepartmentScope();
    const departmentCode = scope ? scope.code : requesting_dept_code;

    const orderField = order_by || 'id';
    const orderDirection = sort_order || 'desc';
    const allowedOrderFields: Record<string, string> = {
      id: 'up.id',
      product_code: 'up.product_code',
      product_name: 'p.name',
      requesting_dept_code: 'up.requesting_dept_code',
      requesting_dept: 'COALESCE(d.name, up.requesting_dept_code)',
      requested_amount: 'up.requested_amount',
      approved_quota: 'up.approved_quota',
      plan_flag: 'up.plan_flag',
      unit: 'p.unit',
      price_per_unit: 'COALESCE(p.cost_price, 0)',
      total_value: 'COALESCE(up.approved_quota, 0) * COALESCE(p.cost_price, 0)',
      budget_year: 'up.budget_year',
      sequence_no: 'up.sequence_no',
      created_at: 'up.created_at',
      updated_at: 'up.updated_at',
    };
    const safeOrderField = allowedOrderFields[orderField] || 'up.id';

    const whereClauses: string[] = [];
    const params: unknown[] = [];

    if (product_code) {
      params.push(`%${product_code}%`);
      whereClauses.push(`(p.name ILIKE $${params.length} OR up.product_code ILIKE $${params.length})`);
    }

    if (departmentCode) {
      params.push(departmentCode);
      whereClauses.push(`up.requesting_dept_code = $${params.length}`);
    }

    if (typeof budget_year === 'number') {
      params.push(budget_year);
      whereClauses.push(`up.budget_year = $${params.length}`);
    }

    if (plan_flag) {
      params.push(plan_flag);
      whereClauses.push(`${purchasePlanFlagSql('up.plan_flag')} = $${params.length}`);
    }

    // Exact match: the page sends dropdown values, and a substring match on 'ยา' also caught 'วัสดุวิทยาศาสตร์การแพทย์'.
    if (category) {
      params.push(category);
      whereClauses.push(`p.category = $${params.length}`);
    }

    if (type) {
      params.push(type);
      whereClauses.push(`p.type = $${params.length}`);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const hasPagination = validatedPage !== undefined || validatedPageSize !== undefined;

    const usagePlanFromSql = `${USAGE_PLAN_FROM_SQL} ${whereSql}`;
    const usagePlanSelect = `SELECT ${USAGE_PLAN_COLUMNS_SQL} ${usagePlanFromSql}`;
    const orderBySql = `ORDER BY ${safeOrderField} ${orderDirection} NULLS LAST, up.id ${orderDirection}`;

    const summarySql = `
      SELECT
        COUNT(*)::int AS count,
        COALESCE(SUM(COALESCE(up.requested_amount, 0) * COALESCE(p.cost_price, 0)), 0)::float8 AS total_requested_value,
        COALESCE(SUM(COALESCE(up.approved_quota, 0) * COALESCE(p.cost_price, 0)), 0)::float8 AS total_approved_value
      ${usagePlanFromSql}
    `;

    if (!hasPagination) {
      const [usagePlansResult, totalCountResult] = await Promise.all([
        pgQuery(`${usagePlanSelect} ${orderBySql}`, params),
        pgQuery(`SELECT COUNT(*)::int AS count ${usagePlanFromSql}`, params),
      ]);

      const result = {
        usage_plans: usagePlansResult.rows,
        totalCount: totalCountResult.rows[0]?.count || 0,
      };

      return NextResponse.json(result);
    }

    const page = validatedPage ?? 1;
    const pageSize = validatedPageSize ?? 20;
    const offset = (page - 1) * pageSize;

    const paginatedParams = [...params, pageSize, offset];

    const [usagePlansResult, totalCountResult, summaryResult] = await Promise.all([
      pgQuery(
        `${usagePlanSelect} ${orderBySql} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        paginatedParams
      ),
      pgQuery(`SELECT COUNT(*)::int AS count ${usagePlanFromSql}`, params),
      pgQuery(summarySql, params),
    ]);
    const summaryRow = summaryResult.rows[0];

    const paginatedResult = {
      usage_plans: usagePlansResult.rows,
      totalCount: totalCountResult.rows[0]?.count || 0,
      total_requested_value: summaryRow?.total_requested_value ?? 0,
      total_approved_value: summaryRow?.total_approved_value ?? 0,
      page,
      page_size: pageSize,
    };

    return NextResponse.json(paginatedResult);
  } catch (error) {
    console.error('Error fetching usage plans:', error);
    return NextResponse.json(
      { error: 'Failed to fetch usage plans' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const access = await requireUsagePlanActor();
  if ('response' in access) return access.response;

  try {
    const body = await request.json();

    const validation = await validateRequest(create_usage_plan_schema, body);
    if (!validation.success) {
      return validation.error;
    }

    const usagePlanData = validation.data;
    const productCode = usagePlanData.product_code ?? null;
    const requestingDeptCode = usagePlanData.requesting_dept_code ?? null;

    const forbidden = forbidOtherDepartment(access.actor, requestingDeptCode);
    if (forbidden) return forbidden;

    if (productCode) {
      const productError = await checkPlannableProducts(pgQuery, [productCode], usagePlanData.plan_flag);
      if (productError) return NextResponse.json({ error: productError }, { status: 400 });
    }

    const client = await pgPool.connect();
    let usagePlan: QueryResult;
    try {
      await client.query('BEGIN');
      const query = (text: string, params?: unknown[]) => client.query(text, params);

      const budgetYear = usagePlanData.budget_year ?? (await getConfiguredBudgetYear(query));
      const sequenceNo = await claimUsagePlanSequence(
        query,
        { budgetYear, requestingDeptCode, productCode },
        usagePlanData.sequence_no ?? null
      );
      if (sequenceNo === null) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: USAGE_PLAN_LIMIT_MESSAGE }, { status: 400 });
      }

      usagePlan = await client.query(
        `INSERT INTO public.usage_plan (product_code, requested_amount, requesting_dept_code, plan_flag, approved_quota, budget_year, sequence_no)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, product_code, requested_amount::float8 AS requested_amount, requesting_dept_code, plan_flag, approved_quota::float8 AS approved_quota, budget_year, sequence_no, created_at, updated_at`,
        [
          productCode,
          usagePlanData.requested_amount ?? null,
          requestingDeptCode,
          normalizePurchasePlanFlag(usagePlanData.plan_flag),
          usagePlanData.approved_quota ?? null,
          budgetYear,
          sequenceNo,
        ]
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    await invalidateCaches();

    const createdUsagePlanResult = await pgQuery(
      `SELECT ${USAGE_PLAN_COLUMNS_SQL} ${USAGE_PLAN_FROM_SQL} WHERE up.id = $1`,
      [usagePlan.rows[0].id]
    );

    return NextResponse.json(createdUsagePlanResult.rows[0] || usagePlan.rows[0], { status: 201 });
  } catch (error) {
    console.error('Error creating usage plan:', error);
    return NextResponse.json(
      { error: 'Failed to create usage plan' },
      { status: 500 }
    );
  }
}
