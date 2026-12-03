-- Amount-only categories (ค่าใช้สอย, ค่าสาธารณูปโภค) have no stock to net out, so their purchase plan
-- (usage_plan.purchase_qty) always equals the plan's quota. A trigger keeps it in step whenever a usage
-- plan's amounts change; before this, editing the amount left purchase_qty at its imported value.
-- is_amount_only_category() is the one SQL list of these categories; keep it in step with
-- AMOUNT_ONLY_CATEGORIES in src/lib/purchase-plan.ts.
BEGIN;

CREATE OR REPLACE FUNCTION public.is_amount_only_category(category text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT btrim(COALESCE(category, '')) IN ('ค่าใช้สอย', 'ค่าสาธารณูปโภค');
$$;

CREATE OR REPLACE FUNCTION public.product_amount_only_category()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF public.is_amount_only_category(NEW.category) THEN
    NEW.cost_price := 1;
    NEW.unit := 'บาท';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.usage_plan_amount_only_purchase_qty()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.product p
    WHERE p.code = NEW.product_code AND public.is_amount_only_category(p.category)
  ) THEN
    -- Same quota rule as the purchase_plan view and usagePlanQuotaSql.
    NEW.purchase_qty := GREATEST(COALESCE(NEW.approved_quota, NEW.requested_amount, 0), 0);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_usage_plan_amount_only_purchase_qty ON public.usage_plan;
CREATE TRIGGER trg_usage_plan_amount_only_purchase_qty
BEFORE INSERT OR UPDATE OF product_code, requested_amount, approved_quota, purchase_qty ON public.usage_plan
FOR EACH ROW EXECUTE FUNCTION public.usage_plan_amount_only_purchase_qty();

-- Bring existing rows in step (fires the trigger).
UPDATE public.usage_plan up
SET purchase_qty = up.purchase_qty
FROM public.product p
WHERE p.code = up.product_code
  AND public.is_amount_only_category(p.category)
  AND up.purchase_qty IS DISTINCT FROM GREATEST(COALESCE(up.approved_quota, up.requested_amount, 0), 0);

COMMIT;
