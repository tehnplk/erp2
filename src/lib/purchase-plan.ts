export type PurchasePlanFlag = 'ในแผน' | 'นอกแผน';

export type PurchasePlanQuery = (
  text: string,
  params?: unknown[]
) => Promise<{ rows: any[]; rowCount?: number | null }>;

// These categories are planned and bought by money only: unit 'บาท' at cost_price 1, so every
// quantity column holds baht (sql/20261203_amount_only_categories.sql). The database keeps the same
// list in public.is_amount_only_category(), which also pins their purchase plan to the quota.
export const AMOUNT_ONLY_CATEGORIES = ['ค่าใช้สอย', 'ค่าสาธารณูปโภค'];
export const isAmountOnlyCategory = (category: string | null | undefined) =>
  AMOUNT_ONLY_CATEGORIES.includes((category ?? '').trim());

export const normalizePurchasePlanFlag =(value: string | null | undefined): PurchasePlanFlag =>
  value === 'นอกแผน' ? 'นอกแผน' : 'ในแผน';

export const purchasePlanFlagSql = (column: string) =>
  `(CASE WHEN COALESCE(${column}, 'ในแผน') = 'นอกแผน' THEN 'นอกแผน' ELSE 'ในแผน' END)`;

// Same rule as the purchase_plan view: a usage plan without an approved quota counts its requested amount.
export const usagePlanQuotaSql = (usagePlanAlias: string) =>
  `GREATEST(COALESCE(${usagePlanAlias}.approved_quota, ${usagePlanAlias}.requested_amount, 0), 0)`;

// Same key and status rule as the purchase_plan view's purchased_summary
// (sql/20261201_purchase_plan_count_live_approvals.sql): purchase_plan_id is never populated.
export const usagePlanHasPurchaseApprovalSql = (usagePlanAlias: string) => `EXISTS (
  SELECT 1
  FROM public.purchase_approval_detail pad
  INNER JOIN public.purchase_approval pa ON pa.id = pad.purchase_approval_id
  WHERE pad.product_code = ${usagePlanAlias}.product_code
    AND COALESCE(pad.budget_year, pa.budget_year) = ${usagePlanAlias}.budget_year
    AND ${purchasePlanFlagSql('pad.usage_plan_flag')} = ${purchasePlanFlagSql(`${usagePlanAlias}.plan_flag`)}
    AND NOT EXISTS (
      SELECT 1 FROM public.approval_doc_status ads
      WHERE ads.code = pa.status AND ads.status IN ('REJECTED', 'CANCELLED')
    )
)`;

export async function usagePlanHasPurchaseApproval(query: PurchasePlanQuery, usagePlanId: number) {
  const result = await query(
    `SELECT ${usagePlanHasPurchaseApprovalSql('up')} AS has_purchase_approval
     FROM public.usage_plan up
     WHERE up.id = $1`,
    [usagePlanId]
  );
  return Boolean(result.rows[0]?.has_purchase_approval);
}
