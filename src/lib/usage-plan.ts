import {
  normalizePurchasePlanFlag,
  purchasePlanFlagSql,
  usagePlanHasPurchaseApprovalSql,
  type PurchasePlanQuery,
} from './purchase-plan.ts';
import { budgetYearSql } from './budget-year.ts';

export const USAGE_PLAN_LIMIT_MESSAGE = 'ในปีงบประมาณนี้ แผนกนี้ ขอใช้สินค้านี้ ครบ 2 ครั้งแล้ว';

export const USAGE_PLAN_COLUMNS_SQL = `
  up.id,
  up.product_code,
  p.name AS product_name,
  p.category,
  p.type,
  p.subtype,
  up.requested_amount::float8 AS requested_amount,
  p.unit,
  COALESCE(p.cost_price, 0)::float8 AS price_per_unit,
  up.requesting_dept_code,
  COALESCE(d.name, up.requesting_dept_code) AS requesting_dept,
  ${purchasePlanFlagSql('up.plan_flag')} AS plan_flag,
  up.approved_quota::float8 AS approved_quota,
  up.budget_year,
  up.sequence_no,
  up.created_at,
  up.updated_at,
  p.is_active AS product_is_active,
  ${usagePlanHasPurchaseApprovalSql('up')} AS has_purchase_approval`;

export const USAGE_PLAN_FROM_SQL = `
  FROM public.usage_plan up
  LEFT JOIN public.product p ON p.code = up.product_code
  LEFT JOIN public.department d ON d.department_code = up.requesting_dept_code`;

// product.allow_in_plan / allow_out_of_plan, as a SQL condition for the given plan flag.
export const productAllowsPlanFlagSql = (productAlias: string, flag: string | null | undefined) =>
  normalizePurchasePlanFlag(flag) === 'นอกแผน' ? `${productAlias}.allow_out_of_plan` : `${productAlias}.allow_in_plan`;

// Deactivating a product stops new plans, not old ones: it stays receivable while a usage plan or
// purchase approval of this or last budget year (goods ordered late can arrive after the rollover) names it.
export const receivableProductSql = (productAlias: string) => {
  const sinceYear = `${budgetYearSql('CURRENT_DATE')} - 1`;
  return `(${productAlias}.is_active = true
    OR EXISTS (SELECT 1 FROM public.usage_plan rup
               WHERE rup.product_code = ${productAlias}.code AND rup.budget_year >= ${sinceYear})
    OR EXISTS (SELECT 1 FROM public.purchase_approval_detail rpad
               JOIN public.purchase_approval rpa ON rpa.id = rpad.purchase_approval_id
               WHERE rpad.product_code = ${productAlias}.code AND COALESCE(rpad.budget_year, rpa.budget_year) >= ${sinceYear}))`;
};

// Returns an error message naming the products that are unknown, inactive, or not allowed under this flag; null when all may be planned.
export async function checkPlannableProducts(
  query: PurchasePlanQuery,
  productCodes: string[],
  flag: string | null | undefined
): Promise<string | null> {
  const { rows } = await query(
    `SELECT c.code,
       p.is_active IS TRUE AS active,
       COALESCE(${productAllowsPlanFlagSql('p', flag)}, false) AS allowed
     FROM unnest($1::text[]) AS c(code)
     LEFT JOIN public.product p ON p.code = c.code
     ORDER BY c.code`,
    [productCodes]
  );
  const unknown = rows.filter((row) => !row.active).map((row) => row.code);
  if (unknown.length > 0) return `ไม่พบสินค้า ${unknown.join(', ')} หรือสินค้าถูกปิดใช้งาน`;
  const disallowed = rows.filter((row) => !row.allowed).map((row) => row.code);
  if (disallowed.length > 0) return `สินค้า ${disallowed.join(', ')} เลือกเป็น${normalizePurchasePlanFlag(flag)}ไม่ได้`;
  return null;
}

const SEQUENCE_SLOTS = [1, 2];

export type UsagePlanKey = {
  budgetYear: number;
  requestingDeptCode: string | null;
  productCode: string | null;
};

// Call inside an open transaction: the advisory lock serialises claims on one key until COMMIT/ROLLBACK.
export async function claimUsagePlanSequence(
  query: PurchasePlanQuery,
  key: UsagePlanKey,
  requestedSequenceNo: number | null,
  excludeUsagePlanId: number | null = null
): Promise<number | null> {
  await query('SELECT pg_advisory_xact_lock(hashtext($1))', [
    JSON.stringify(['usage_plan', key.budgetYear, key.requestingDeptCode, key.productCode]),
  ]);

  const { rows } = await query(
    `SELECT sequence_no
     FROM public.usage_plan
     WHERE budget_year = $1
       AND requesting_dept_code IS NOT DISTINCT FROM $2
       AND product_code IS NOT DISTINCT FROM $3
       AND id IS DISTINCT FROM $4`,
    [key.budgetYear, key.requestingDeptCode, key.productCode, excludeUsagePlanId]
  );

  if (rows.length >= SEQUENCE_SLOTS.length) return null;

  const taken = new Set(rows.map((row) => Number(row.sequence_no)));
  if (requestedSequenceNo !== null) {
    return taken.has(requestedSequenceNo) ? null : requestedSequenceNo;
  }
  return SEQUENCE_SLOTS.find((slot) => !taken.has(slot)) ?? null;
}
