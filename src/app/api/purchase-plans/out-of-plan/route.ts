import { NextRequest, NextResponse } from 'next/server';
import { pgPool, pgQuery } from '@/lib/pg';
import { apiError, apiForbidden, apiSuccess } from '@/lib/api-response';
import { USAGE_PLAN_LIMIT_MESSAGE, claimUsagePlanSequence } from '@/lib/usage-plan';
import { invalidateCaches } from '@/lib/redis';
import { pgConflictMessage } from '@/lib/purchase-approval';
import { forbidOtherDepartment, requireUsagePlanActor } from '@/lib/usage-plan-server';

const MAX_PRODUCTS = 30;

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const departmentCode = (searchParams.get('department_code') || '').trim();
    const category = (searchParams.get('category') || '').trim();
    const search = (searchParams.get('search') || '').trim();

    const [departmentsResult, categoriesResult] = await Promise.all([
      pgQuery(
        `SELECT department_code, name
         FROM public.department
         WHERE is_active = true
           AND department_code IS NOT NULL
           AND department_code <> ''
         ORDER BY department_code ASC`,
      ),
      pgQuery(
        `SELECT DISTINCT category
         FROM public.product
         WHERE is_active = true
           AND category IS NOT NULL
           AND category <> ''
         ORDER BY category ASC`,
      ),
    ]);

    if (!departmentCode || !category || !search) {
      return NextResponse.json({
        departments: departmentsResult.rows,
        categories: categoriesResult.rows.map((row: { category?: string }) => row.category).filter(Boolean),
        products: [],
      });
    }

    const productResult = await pgQuery(
      `SELECT
         p.id,
         p.code,
         p.name,
         p.category,
         p.type,
         p.subtype,
         p.unit,
         COALESCE(p.cost_price, 0)::float8 AS cost_price,
         d.department_code AS purchase_department_code,
         d.name AS purchase_department_name
       FROM public.product p
       LEFT JOIN public.department d ON d.id = p.purchase_department_id
       WHERE p.is_active = true
         AND p.allow_out_of_plan = true
         AND p.category = $1
         AND d.department_code = $2
         AND (p.code ILIKE $3 OR p.name ILIKE $3)
       ORDER BY p.code ASC
       LIMIT $4`,
      [category, departmentCode, `%${search}%`, MAX_PRODUCTS],
    );

    return NextResponse.json({
      departments: departmentsResult.rows,
      categories: categoriesResult.rows.map((row: { category?: string }) => row.category).filter(Boolean),
      products: productResult.rows,
    });
  } catch (error) {
    console.error('Error fetching out-of-plan product options:', error);
    return NextResponse.json({ error: 'Failed to fetch out-of-plan product options' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const access = await requireUsagePlanActor();
  if ('response' in access) return access.response;
  if (access.actor.role !== 'Admin') {
    return apiForbidden('เฉพาะผู้ดูแลระบบเท่านั้นที่เพิ่มแผนจัดซื้อนอกแผนการใช้ได้');
  }

  try {
    const body = await request.json();
    const productCode = (body?.product_code || '').trim();
    const requestingDeptCode = (body?.requesting_dept_code || '').trim();
    const category = (body?.category || '').trim();
    const budgetYear = Number(body?.budget_year);
    const qty = Math.round(Number(body?.purchase_qty) * 100) / 100;

    if (!productCode) {
      return apiError('กรุณาเลือกรหัสสินค้า', 400);
    }
    if (!requestingDeptCode) {
      return apiError('กรุณาเลือกหน่วยงาน', 400);
    }
    const forbidden = forbidOtherDepartment(access.actor, requestingDeptCode);
    if (forbidden) return forbidden;
    if (!category) {
      return apiError('กรุณาเลือกหมวดสินค้า', 400);
    }
    if (!Number.isFinite(budgetYear) || budgetYear <= 0) {
      return apiError('กรุณาระบุปีงบที่ถูกต้อง', 400);
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      return apiError('กรุณาระบุจำนวนที่ต้องการจัดซื้อให้มากกว่า 0', 400);
    }

    const productResult = await pgQuery<{
      category: string | null;
      purchase_department_code: string | null;
      allow_out_of_plan: boolean;
    }>(
      `SELECT
         p.category,
         p.allow_out_of_plan,
         d.department_code AS purchase_department_code
       FROM public.product p
       LEFT JOIN public.department d ON d.id = p.purchase_department_id
       WHERE p.code = $1
         AND p.is_active = true
       LIMIT 1`,
      [productCode],
    );

    const product = productResult.rows[0];
    if (!product) {
      return apiError('ไม่พบสินค้าในระบบ', 404);
    }
    if (!product.allow_out_of_plan) {
      return apiError(`สินค้า ${productCode} เลือกเป็นนอกแผนไม่ได้`, 400);
    }
    if ((product.category || '') !== category) {
      return apiError('หมวดสินค้าที่เลือกไม่ตรงกับสินค้า', 400);
    }
    if ((product.purchase_department_code || '') !== requestingDeptCode) {
      return apiError('หน่วยงานที่เลือกไม่ตรงกับหน่วยงานจัดซื้อของสินค้า', 400);
    }

    const client = await pgPool.connect();
    let usagePlanId: number | undefined;
    try {
      await client.query('BEGIN');
      const query = (text: string, params?: unknown[]) => client.query(text, params);
      const sequenceNo = await claimUsagePlanSequence(
        query,
        { budgetYear: Math.trunc(budgetYear), requestingDeptCode, productCode },
        null,
      );
      if (sequenceNo === null) {
        await client.query('ROLLBACK');
        return apiError(USAGE_PLAN_LIMIT_MESSAGE, 400);
      }

      const usageInsert = await client.query<{ id: number }>(
        `INSERT INTO public.usage_plan
           (product_code, requested_amount, requesting_dept_code, plan_flag, approved_quota, budget_year, sequence_no)
         VALUES ($1, $2, $3, 'นอกแผน', $2, $4, $5)
         RETURNING id`,
        [productCode, qty, requestingDeptCode, Math.trunc(budgetYear), sequenceNo],
      );
      await client.query('COMMIT');
      usagePlanId = usageInsert.rows[0]?.id;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    if (!usagePlanId) {
      return apiError('ไม่สามารถสร้าง usage plan นอกแผนได้', 500);
    }

    await invalidateCaches();

    return apiSuccess(
      {
        usage_plan_id: usagePlanId,
        plan_flag: 'นอกแผน',
      },
      'บันทึก usage_plan นอกแผนเรียบร้อยแล้ว และ purchase_plan view จะแสดงเป็นนอกแผนอัตโนมัติ',
      undefined,
      201,
    );
  } catch (error) {
    const conflict = pgConflictMessage(error);
    if (conflict) {
      return apiError(conflict, 409);
    }
    console.error('Error creating out-of-plan purchase plan:', error);
    return apiError('Failed to create out-of-plan purchase plan');
  }
}
