-- Purchase approval quantities become decimal (numeric(14,2)), matching usage_plan quantities.
-- purchased_qty in the dependent views changes from integer to double precision, like purchase_qty,
-- so Postgres needs the views dropped and recreated around the column type change.
BEGIN;

DROP VIEW public.v_purchase_plan_approval_progress;
DROP VIEW public.purchase_plan;
DROP VIEW public.zz_test_purchase_plan;

ALTER TABLE public.purchase_approval_detail
  ALTER COLUMN proposed_quantity TYPE numeric(14,2),
  ALTER COLUMN approved_quantity TYPE numeric(14,2);

CREATE VIEW public.purchase_plan AS
 WITH usage_summary AS (
         SELECT min(up.id) AS id,
            min(up.id) AS usage_plan_id,
            min(up.sequence_no) AS sequence_no,
            up.product_code,
            min(up.budget_year) AS budget_year,
            COALESCE(p_1.purchase_department_id, 0) AS purchase_department_id,
                CASE
                    WHEN COALESCE(up.plan_flag, 'ในแผน'::character varying)::text = 'นอกแผน'::text THEN 'นอกแผน'::text
                    ELSE 'ในแผน'::text
                END AS usage_plan_flag,
            sum(COALESCE(up.requested_amount, 0::numeric)) AS requested_amount,
            sum(GREATEST(COALESCE(up.approved_quota, up.requested_amount, 0::numeric), 0::numeric)) AS approved_quota,
            sum(up.purchase_qty) AS planned_purchase_qty,
            string_agg(DISTINCT COALESCE(d.name, up.requesting_dept_code::text), ', '::text ORDER BY (COALESCE(d.name, up.requesting_dept_code::text))) AS requesting_dept,
            count(*)::integer AS usage_plan_count
           FROM usage_plan up
             LEFT JOIN product p_1 ON p_1.code = up.product_code
             LEFT JOIN department d ON d.department_code::text = up.requesting_dept_code::text
          WHERE up.product_code IS NOT NULL AND up.budget_year IS NOT NULL
          GROUP BY up.product_code, up.budget_year, (COALESCE(p_1.purchase_department_id, 0)), (
                CASE
                    WHEN COALESCE(up.plan_flag, 'ในแผน'::character varying)::text = 'นอกแผน'::text THEN 'นอกแผน'::text
                    ELSE 'ในแผน'::text
                END)
        ), inventory_snapshot AS (
         SELECT p_stock.code AS product_code,
            COALESCE(sum(isl.qty_on_hand), 0::numeric)::integer AS inventory_qty,
            COALESCE(sum(isl.total_value), 0::numeric)::double precision AS inventory_value
           FROM inventory_stock_lot isl
             JOIN product p_stock ON p_stock.id = isl.product_id
          GROUP BY p_stock.code
        ), purchased_summary AS (
         SELECT COALESCE(pad.product_code, p_1.code) AS product_code,
            COALESCE(pad.budget_year, pa.budget_year) AS budget_year,
                CASE
                    WHEN COALESCE(pad.usage_plan_flag, 'ในแผน'::text) = 'นอกแผน'::text THEN 'นอกแผน'::text
                    ELSE 'ในแผน'::text
                END AS usage_plan_flag,
            COALESCE(sum(COALESCE(pad.proposed_quantity, pad.approved_quantity, 0::numeric)), 0::numeric)::double precision AS purchased_qty
           FROM purchase_approval_detail pad
             JOIN purchase_approval pa ON pa.id = pad.purchase_approval_id
             LEFT JOIN product p_1 ON p_1.code = pad.product_code
          WHERE COALESCE(pad.product_code, p_1.code) IS NOT NULL AND COALESCE(pad.budget_year, pa.budget_year) IS NOT NULL AND NOT (EXISTS ( SELECT 1
                   FROM approval_doc_status ads
                  WHERE ads.code::text = pa.status::text AND (ads.status = ANY (ARRAY['REJECTED'::text, 'CANCELLED'::text]))))
          GROUP BY (COALESCE(pad.product_code, p_1.code)), (COALESCE(pad.budget_year, pa.budget_year)), (
                CASE
                    WHEN COALESCE(pad.usage_plan_flag, 'ในแผน'::text) = 'นอกแผน'::text THEN 'นอกแผน'::text
                    ELSE 'ในแผน'::text
                END)
        ), planned AS (
         SELECT us_1.id,
            COALESCE(us_1.planned_purchase_qty, GREATEST(COALESCE(us_1.approved_quota, 0::numeric) - COALESCE(inv_1.inventory_qty, 0)::numeric, 0::numeric)) AS purchase_qty
           FROM usage_summary us_1
             LEFT JOIN inventory_snapshot inv_1 ON inv_1.product_code = us_1.product_code
        )
 SELECT us.id,
    us.usage_plan_id,
    us.sequence_no,
    us.budget_year,
    us.product_code,
    p.name AS product_name,
    p.category,
    p.type AS product_type,
    p.subtype AS product_subtype,
    p.unit,
    COALESCE(p.cost_price, 0::numeric)::double precision AS unit_price,
    us.requested_amount::double precision AS requested_amount,
    us.approved_quota::double precision AS qouta_qty,
    us.approved_quota::double precision AS approved_quota,
    us.requesting_dept,
    us.usage_plan_flag,
    us.purchase_department_id,
    pd.department_code AS purchase_department_code,
    pd.name AS purchase_department_name,
    COALESCE(inv.inventory_qty, 0) AS inventory_qty,
    COALESCE(inv.inventory_value, 0::double precision) AS inventory_value,
    COALESCE(purchased_summary.purchased_qty, 0::double precision) AS purchased_qty,
    planned.purchase_qty::double precision AS purchase_qty,
    round(planned.purchase_qty * COALESCE(p.cost_price, 0::numeric), 2)::double precision AS purchase_value,
    us.usage_plan_count
   FROM usage_summary us
     JOIN planned ON planned.id = us.id
     LEFT JOIN product p ON p.code = us.product_code
     LEFT JOIN department pd ON pd.id = us.purchase_department_id
     LEFT JOIN inventory_snapshot inv ON inv.product_code = us.product_code
     LEFT JOIN purchased_summary ON purchased_summary.product_code = us.product_code AND purchased_summary.budget_year = us.budget_year AND purchased_summary.usage_plan_flag = us.usage_plan_flag;

CREATE VIEW public.v_purchase_plan_approval_progress AS
 SELECT pp.id AS purchase_plan_id,
    COALESCE(pp.purchase_qty, 0::double precision) AS planned_qty,
    COALESCE(sum(COALESCE(pad.proposed_quantity, pad.approved_quantity, 0::numeric)), 0::numeric)::double precision AS purchased_qty,
    GREATEST(COALESCE(pp.purchase_qty, 0::double precision) - COALESCE(sum(COALESCE(pad.proposed_quantity, pad.approved_quantity, 0::numeric)), 0::numeric)::double precision, 0::double precision) AS remaining_qty,
        CASE
            WHEN COALESCE(pp.purchase_qty, 0::double precision) <= COALESCE(sum(COALESCE(pad.proposed_quantity, pad.approved_quantity, 0::numeric)), 0::numeric)::double precision THEN true
            ELSE false
        END AS is_fully_approved
   FROM purchase_plan pp
     LEFT JOIN purchase_approval_detail pad ON COALESCE(pad.product_code, ''::text) = COALESCE(pp.product_code, ''::text) AND COALESCE(pad.budget_year, 0) = COALESCE(pp.budget_year, 0) AND
        CASE
            WHEN COALESCE(pad.usage_plan_flag, 'ในแผน'::text) = 'นอกแผน'::text THEN 'นอกแผน'::text
            ELSE 'ในแผน'::text
        END = pp.usage_plan_flag
  GROUP BY pp.id, pp.purchase_qty;

-- Unused test view, recreated as it was.
CREATE VIEW public.zz_test_purchase_plan AS
 WITH usage_summary AS (
         SELECT min(up.id) AS id,
            min(up.id) AS usage_plan_id,
            min(up.sequence_no) AS sequence_no,
            up.product_code,
            min(up.budget_year) AS budget_year,
            COALESCE(p_1.purchase_department_id, 0) AS purchase_department_id,
                CASE
                    WHEN COALESCE(up.plan_flag, 'ในแผน'::character varying)::text = 'นอกแผน'::text THEN 'นอกแผน'::text
                    ELSE 'ในแผน'::text
                END AS usage_plan_flag,
            sum(COALESCE(up.requested_amount, 0::numeric))::integer AS requested_amount,
            sum(GREATEST(COALESCE(up.approved_quota, up.requested_amount, 0::numeric), 0::numeric))::integer AS approved_quota,
            string_agg(DISTINCT COALESCE(d.name, up.requesting_dept_code::text), ', '::text ORDER BY (COALESCE(d.name, up.requesting_dept_code::text))) AS requesting_dept,
            count(*)::integer AS usage_plan_count
           FROM usage_plan up
             LEFT JOIN product p_1 ON p_1.code = up.product_code
             LEFT JOIN department d ON d.department_code::text = up.requesting_dept_code::text
          WHERE up.product_code IS NOT NULL AND up.budget_year IS NOT NULL
          GROUP BY up.product_code, up.budget_year, (COALESCE(p_1.purchase_department_id, 0)), (
                CASE
                    WHEN COALESCE(up.plan_flag, 'ในแผน'::character varying)::text = 'นอกแผน'::text THEN 'นอกแผน'::text
                    ELSE 'ในแผน'::text
                END)
        ), inventory_snapshot AS (
         SELECT p_stock.code AS product_code,
            COALESCE(sum(isl.qty_on_hand), 0::numeric)::integer AS inventory_qty,
            COALESCE(sum(isl.total_value), 0::numeric)::double precision AS inventory_value
           FROM inventory_stock_lot isl
             JOIN product p_stock ON p_stock.id = isl.product_id
          GROUP BY p_stock.code
        ), purchased_summary AS (
         SELECT COALESCE(pad.product_code, p_1.code) AS product_code,
            pa.budget_year,
            COALESCE(pad.purchase_department_id, p_1.purchase_department_id, 0) AS purchase_department_id,
                CASE
                    WHEN COALESCE(pad.usage_plan_flag, 'ในแผน'::text) = 'นอกแผน'::text THEN 'นอกแผน'::text
                    ELSE 'ในแผน'::text
                END AS usage_plan_flag,
            COALESCE(sum(COALESCE(pad.proposed_quantity, pad.approved_quantity, 0::numeric)), 0::numeric)::integer AS purchased_qty
           FROM purchase_approval_detail pad
             JOIN purchase_approval pa ON pa.id = pad.purchase_approval_id
             LEFT JOIN product p_1 ON p_1.code = pad.product_code
          WHERE COALESCE(pad.product_code, p_1.code) IS NOT NULL AND pa.budget_year IS NOT NULL
          GROUP BY (COALESCE(pad.product_code, p_1.code)), pa.budget_year, (COALESCE(pad.purchase_department_id, p_1.purchase_department_id, 0)), (
                CASE
                    WHEN COALESCE(pad.usage_plan_flag, 'ในแผน'::text) = 'นอกแผน'::text THEN 'นอกแผน'::text
                    ELSE 'ในแผน'::text
                END)
        )
 SELECT us.id,
    us.usage_plan_id,
    us.sequence_no,
    us.budget_year,
    us.product_code,
    p.name AS product_name,
    p.category,
    p.type AS product_type,
    p.subtype AS product_subtype,
    p.unit,
    COALESCE(p.cost_price, 0::numeric)::double precision AS unit_price,
    us.requested_amount,
    us.approved_quota AS qouta_qty,
    us.approved_quota,
    us.requesting_dept,
    us.usage_plan_flag,
    us.purchase_department_id,
    pd.department_code AS purchase_department_code,
    pd.name AS purchase_department_name,
    COALESCE(inv.inventory_qty, 0) AS inventory_qty,
    COALESCE(inv.inventory_value, 0::double precision) AS inventory_value,
    COALESCE(purchased_summary.purchased_qty, 0) AS purchased_qty,
    GREATEST(COALESCE(us.approved_quota, 0) - COALESCE(inv.inventory_qty, 0), 0) AS purchase_qty,
    round(GREATEST(COALESCE(us.approved_quota, 0) - COALESCE(inv.inventory_qty, 0), 0)::numeric * COALESCE(p.cost_price, 0::numeric), 2)::double precision AS purchase_value,
    us.usage_plan_count
   FROM usage_summary us
     LEFT JOIN product p ON p.code = us.product_code
     LEFT JOIN department pd ON pd.id = us.purchase_department_id
     LEFT JOIN inventory_snapshot inv ON inv.product_code = us.product_code
     LEFT JOIN purchased_summary ON purchased_summary.product_code = us.product_code AND purchased_summary.budget_year = us.budget_year AND purchased_summary.purchase_department_id = us.purchase_department_id AND purchased_summary.usage_plan_flag = us.usage_plan_flag;

COMMIT;
