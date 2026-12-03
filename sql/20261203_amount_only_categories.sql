-- ค่าใช้สอย and ค่าสาธารณูปโภค are planned and bought by money only. Their products become unit
-- 'บาท' at cost_price 1, so every quantity (usage plan, purchase plan, approval line) holds baht and
-- the existing value and quota arithmetic (quantity x cost_price) keeps working unchanged.
-- Existing quantities are converted: quantity x old cost_price for plans, the line amount for approvals.
-- Old values are kept in amount_only_backup_20261203.
BEGIN;

CREATE TABLE public.amount_only_backup_20261203 AS
SELECT 'product'::text AS source, p.id, p.code AS product_code, p.cost_price AS v1, NULL::numeric AS v2, NULL::numeric AS v3, p.unit AS unit
FROM public.product p
WHERE p.category IN ('ค่าใช้สอย', 'ค่าสาธารณูปโภค')
UNION ALL
SELECT 'usage_plan', up.id, up.product_code, up.requested_amount, up.approved_quota, up.purchase_qty, NULL
FROM public.usage_plan up
JOIN public.product p ON p.code = up.product_code
WHERE p.category IN ('ค่าใช้สอย', 'ค่าสาธารณูปโภค')
UNION ALL
SELECT 'purchase_approval_detail', pad.id, pad.product_code, pad.proposed_quantity, pad.approved_quantity, pad.cal_unit_price, NULL
FROM public.purchase_approval_detail pad
JOIN public.product p ON p.code = pad.product_code
WHERE p.category IN ('ค่าใช้สอย', 'ค่าสาธารณูปโภค');

UPDATE public.usage_plan up
SET requested_amount = up.requested_amount * COALESCE(p.cost_price, 0),
    approved_quota = up.approved_quota * COALESCE(p.cost_price, 0),
    purchase_qty = up.purchase_qty * COALESCE(p.cost_price, 0)
FROM public.product p
WHERE p.code = up.product_code
  AND p.category IN ('ค่าใช้สอย', 'ค่าสาธารณูปโภค');

UPDATE public.purchase_approval_detail pad
SET proposed_quantity = CASE WHEN pad.proposed_quantity IS NULL THEN NULL ELSE COALESCE(pad.proposed_amount, pad.proposed_quantity * COALESCE(pad.cal_unit_price, 0)) END,
    approved_quantity = CASE WHEN COALESCE(pad.approved_quantity, 0) = 0 THEN pad.approved_quantity ELSE COALESCE(NULLIF(pad.approved_amount, 0), pad.proposed_amount, pad.approved_quantity * COALESCE(pad.cal_unit_price, 0)) END,
    cal_unit_price = 1
FROM public.product p
WHERE p.code = pad.product_code
  AND p.category IN ('ค่าใช้สอย', 'ค่าสาธารณูปโภค');

UPDATE public.product
SET cost_price = 1,
    unit = 'บาท'
WHERE category IN ('ค่าใช้สอย', 'ค่าสาธารณูปโภค');

-- Products added or edited later in these categories stay money-only. Keep the list in step with
-- AMOUNT_ONLY_CATEGORIES in src/lib/purchase-plan.ts.
CREATE OR REPLACE FUNCTION public.product_amount_only_category()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.category IN ('ค่าใช้สอย', 'ค่าสาธารณูปโภค') THEN
    NEW.cost_price := 1;
    NEW.unit := 'บาท';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_product_amount_only_category
BEFORE INSERT OR UPDATE OF category, cost_price, unit ON public.product
FOR EACH ROW EXECUTE FUNCTION public.product_amount_only_category();

COMMIT;
