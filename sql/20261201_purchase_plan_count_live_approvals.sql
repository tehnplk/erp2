-- purchased_qty ("ซื้อแล้ว") now
--   * ignores REJECTED and CANCELLED approvals, so cancelling a document gives its quota back;
--   * counts each line under the line's own plan year (pad.budget_year), the same key the quota
--     check in src/lib/purchase-approval.ts uses, instead of the document date's year.
-- Only the purchased_summary CTE changes; columns and types stay the same, so CREATE OR REPLACE works.
BEGIN;

CREATE OR REPLACE VIEW public.purchase_plan AS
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
            sum(COALESCE(up.requested_amount, 0)) AS requested_amount,
            sum(GREATEST(COALESCE(up.approved_quota, up.requested_amount, 0), 0)) AS approved_quota,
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
            COALESCE(sum(COALESCE(pad.proposed_quantity, pad.approved_quantity, 0)), 0::bigint)::integer AS purchased_qty
           FROM purchase_approval_detail pad
             JOIN purchase_approval pa ON pa.id = pad.purchase_approval_id
             LEFT JOIN product p_1 ON p_1.code = pad.product_code
          WHERE COALESCE(pad.product_code, p_1.code) IS NOT NULL
            AND COALESCE(pad.budget_year, pa.budget_year) IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM approval_doc_status ads
              WHERE ads.code = pa.status AND ads.status IN ('REJECTED', 'CANCELLED')
            )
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
    COALESCE(purchased_summary.purchased_qty, 0) AS purchased_qty,
    planned.purchase_qty::double precision AS purchase_qty,
    round(planned.purchase_qty * COALESCE(p.cost_price, 0::numeric), 2)::double precision AS purchase_value,
    us.usage_plan_count
   FROM usage_summary us
     JOIN planned ON planned.id = us.id
     LEFT JOIN product p ON p.code = us.product_code
     LEFT JOIN department pd ON pd.id = us.purchase_department_id
     LEFT JOIN inventory_snapshot inv ON inv.product_code = us.product_code
     LEFT JOIN purchased_summary ON purchased_summary.product_code = us.product_code AND purchased_summary.budget_year = us.budget_year AND purchased_summary.usage_plan_flag = us.usage_plan_flag;

COMMIT;
