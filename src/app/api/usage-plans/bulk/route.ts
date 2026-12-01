import { NextRequest, NextResponse } from 'next/server';
import { pgPool, pgQuery } from '@/lib/pg';
import { normalizePurchasePlanFlag } from '@/lib/purchase-plan';
import { invalidateCaches } from '@/lib/redis';
import {
  USAGE_PLAN_COLUMNS_SQL,
  USAGE_PLAN_FROM_SQL,
  USAGE_PLAN_LIMIT_MESSAGE,
  checkPlannableProducts,
  claimUsagePlanSequence,
} from '@/lib/usage-plan';
import { forbidOtherDepartment, requireUsagePlanActor } from '@/lib/usage-plan-server';
import { validateRequest } from '@/lib/validation/validate';
import { bulk_create_usage_plan_schema } from '@/lib/validation/schemas';

export async function POST(request: NextRequest) {
  const access = await requireUsagePlanActor();
  if ('response' in access) return access.response;

  try {
    const body = await request.json().catch(() => null);
    const validation = await validateRequest(bulk_create_usage_plan_schema, body);
    if (!validation.success) return validation.error;

    const { requesting_dept_code, budget_year, items } = validation.data;

    const forbidden = forbidOtherDepartment(access.actor, requesting_dept_code);
    if (forbidden) return forbidden;

    const seen_product_codes = new Set<string>();
    for (const item of items) {
      if (seen_product_codes.has(item.product_code)) {
        return NextResponse.json({ error: `พบรหัสสินค้า ${item.product_code} ซ้ำในรายการที่เพิ่ม` }, { status: 400 });
      }
      seen_product_codes.add(item.product_code);
    }

    const plan_flag = normalizePurchasePlanFlag(validation.data.plan_flag);
    const product_error = await checkPlannableProducts(pgQuery, [...seen_product_codes], plan_flag);
    if (product_error) {
      return NextResponse.json({ error: product_error }, { status: 400 });
    }

    const created_ids: number[] = [];
    const client = await pgPool.connect();
    const query = (text: string, values?: unknown[]) => client.query(text, values);

    try {
      await client.query('BEGIN');

      // A fixed lock order keeps two overlapping bulk requests from deadlocking on the advisory locks.
      for (const item of [...items].sort((a, b) => (a.product_code < b.product_code ? -1 : 1))) {
        const sequence_no = await claimUsagePlanSequence(
          query,
          { budgetYear: budget_year, requestingDeptCode: requesting_dept_code, productCode: item.product_code },
          null
        );
        if (sequence_no === null) {
          await client.query('ROLLBACK');
          return NextResponse.json({ error: `${USAGE_PLAN_LIMIT_MESSAGE} (${item.product_code})` }, { status: 400 });
        }

        const insert_result = await client.query<{ id: number }>(
          `INSERT INTO public.usage_plan (
            product_code,
            requested_amount,
            requesting_dept_code,
            plan_flag,
            approved_quota,
            budget_year,
            sequence_no
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)
          RETURNING id`,
          [
            item.product_code,
            item.requested_amount,
            requesting_dept_code,
            plan_flag,
            item.requested_amount,
            budget_year,
            sequence_no,
          ]
        );

        created_ids.push(insert_result.rows[0].id);
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    await invalidateCaches();

    const created_rows_result = await pgQuery(
      `SELECT ${USAGE_PLAN_COLUMNS_SQL} ${USAGE_PLAN_FROM_SQL} WHERE up.id = ANY($1::int[]) ORDER BY up.id DESC`,
      [created_ids]
    );

    return NextResponse.json(
      {
        created_count: created_ids.length,
        usage_plans: created_rows_result.rows,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('Error creating usage plans in bulk:', error);
    return NextResponse.json({ error: 'Failed to create usage plans in bulk' }, { status: 500 });
  }
}
