import { NextRequest } from 'next/server';
import { pgQuery } from '@/lib/pg';
import { apiSuccess, apiError } from '@/lib/api-response';
import { get_approval_doc_status_code } from '@/lib/approval-doc-status';
import { getDepartmentScope } from '@/lib/department-scope';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);

    // Get query parameters
    const product_name = searchParams.get('product_name');
    const category = searchParams.get('category');
    const product_type = searchParams.get('product_type');
    const product_subtype = searchParams.get('product_subtype');
    // A User sees only the approvals its own department purchases.
    const scope = await getDepartmentScope();
    const purchase_department = scope ? null : searchParams.get('purchase_department') || searchParams.get('department');
    const budget_year = searchParams.get('budget_year');
    const status = searchParams.get('status');
    const order_by = searchParams.get('order_by') || 'created_at';
    const sort_order = searchParams.get('sort_order') === 'asc' ? 'ASC' : 'DESC';
    const page = parseInt(searchParams.get('page') || '1');
    const page_size = parseInt(searchParams.get('page_size') || '20');

    if (budget_year && !/^\d{4}$/.test(budget_year)) {
      return apiError('ปีงบประมาณไม่ถูกต้อง', 400);
    }

    const whereClauses: string[] = [];
    const params: unknown[] = [];

    if (product_name) {
      params.push(`%${product_name}%`);
      whereClauses.push(`(
        EXISTS (
          SELECT 1
          FROM public.purchase_approval_detail pad_filter
          LEFT JOIN public.product p_filter ON p_filter.code = pad_filter.product_code
          WHERE pad_filter.purchase_approval_id = pa.id
            AND (
              COALESCE(pad_filter.product_code, '') ILIKE $${params.length}
              OR COALESCE(pad_filter.product_name, p_filter.name, '') ILIKE $${params.length}
            )
        )
      )`);
    }
    if (category) {
      params.push(category);
      whereClauses.push(`
        EXISTS (
          SELECT 1
          FROM public.purchase_approval_detail pad_filter
          LEFT JOIN public.product p_filter ON p_filter.code = pad_filter.product_code
          WHERE pad_filter.purchase_approval_id = pa.id
            AND COALESCE(p_filter.category, '') = $${params.length}
        )
      `);
    }
    if (product_type) {
      params.push(product_type);
      whereClauses.push(`
        EXISTS (
          SELECT 1
          FROM public.purchase_approval_detail pad_filter
          LEFT JOIN public.product p_filter ON p_filter.code = pad_filter.product_code
          WHERE pad_filter.purchase_approval_id = pa.id
            AND COALESCE(p_filter.type, '') = $${params.length}
        )
      `);
    }
    if (product_subtype) {
      params.push(product_subtype);
      whereClauses.push(`
        EXISTS (
          SELECT 1
          FROM public.purchase_approval_detail pad_filter
          LEFT JOIN public.product p_filter ON p_filter.code = pad_filter.product_code
          WHERE pad_filter.purchase_approval_id = pa.id
            AND COALESCE(p_filter.subtype, '') = $${params.length}
        )
      `);
    }
    if (purchase_department) {
      params.push(purchase_department);
      whereClauses.push(`
        EXISTS (
          SELECT 1
          FROM public.purchase_approval_detail pad_filter
          LEFT JOIN public.product p_filter ON p_filter.code = pad_filter.product_code
          LEFT JOIN public.department d_filter ON d_filter.id = p_filter.purchase_department_id
          WHERE pad_filter.purchase_approval_id = pa.id
            AND COALESCE(d_filter.name, d_filter.department_code) = $${params.length}
        )
      `);
    }
    if (scope) {
      params.push(scope.id);
      whereClauses.push(`
        EXISTS (
          SELECT 1
          FROM public.purchase_approval_detail pad_filter
          JOIN public.product p_filter ON p_filter.code = pad_filter.product_code
          WHERE pad_filter.purchase_approval_id = pa.id
            AND p_filter.purchase_department_id = $${params.length}
        )
      `);
    }
    if (budget_year) {
      params.push(Number(budget_year));
      whereClauses.push(`pa.budget_year = $${params.length}`);
    }
    if (status) {
      const statusCode = await get_approval_doc_status_code(status);
      params.push(statusCode || status);
      whereClauses.push(`pa.status = $${params.length}`);
    }

    const allowedOrderFields: Record<string, string> = {
      id: 'pa.id',
      created_at: 'pa.created_at',
      purchase_department: 'purchase_department',
      approve_code: 'pa.approve_code',
      doc_no: 'pa.doc_no',
      doc_date: 'pa.doc_date',
      total_amount: 'pa.total_amount',
      status: 'ads.status',
      item_count: 'item_count',
      budget_year: 'pa.budget_year',
      department: 'department',
    };

    const safeOrderField = allowedOrderFields[order_by] || 'pa.created_at';

    const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const hasPagination = searchParams.has('page') || searchParams.has('page_size');
    const currentPage = page > 0 ? page : 1;
    const currentPageSize = page_size > 0 ? page_size : 20;
    const pageSql = hasPagination ? `LIMIT $${params.length + 1} OFFSET $${params.length + 2}` : '';
    const pageParams = hasPagination ? [...params, currentPageSize, (currentPage - 1) * currentPageSize] : params;

    const mainQuery = `
      SELECT
        pa.id,
        pa.approve_code,
        pa.doc_no,
        to_char(pa.doc_date, 'YYYY-MM-DD') AS doc_date,
        pa.budget_year,
        pa.seller_id,
        COALESCE(pa.is_inspection, false) AS is_inspection,
        ads.status,
        pa.status AS status_code,
        pa.total_amount,
        pa.total_items,
        pa.prepared_by,
        pa.approved_by,
        pa.approved_at,
        pa.notes,
        pa.created_at,
        pa.updated_at,
        pa.version,
        STRING_AGG(DISTINCT COALESCE(pad.requesting_dept_text, ''), ', ') FILTER (WHERE COALESCE(pad.requesting_dept_text, '') <> '') AS department,
        MAX(purchase_department_summary.purchase_department) as purchase_department,
        COUNT(pad.id)::int as item_count
      FROM public.purchase_approval pa
      LEFT JOIN public.approval_doc_status ads ON ads.code = pa.status AND ads.is_active = true
      LEFT JOIN public.purchase_approval_detail pad ON pad.purchase_approval_id = pa.id
      LEFT JOIN (
        SELECT DISTINCT ON (pad_first.purchase_approval_id)
          pad_first.purchase_approval_id,
          COALESCE(purchase_pd_first.name, purchase_pd_first.department_code) AS purchase_department
        FROM public.purchase_approval_detail pad_first
        LEFT JOIN public.product p_first ON p_first.code = pad_first.product_code
        LEFT JOIN public.department purchase_pd_first ON purchase_pd_first.id = p_first.purchase_department_id
        ORDER BY pad_first.purchase_approval_id, pad_first.line_number ASC, pad_first.id ASC
      ) purchase_department_summary ON purchase_department_summary.purchase_approval_id = pa.id
      ${whereSql}
      GROUP BY pa.id, pa.approve_code, pa.doc_no, pa.doc_date, pa.budget_year, pa.seller_id, pa.is_inspection, ads.status, pa.status, pa.total_amount, pa.total_items,
               pa.prepared_by, pa.approved_by, pa.approved_at, pa.notes, pa.created_at, pa.updated_at, pa.version
      ORDER BY ${safeOrderField} ${sort_order}, pa.id ${sort_order}
      ${pageSql}
    `;

    const subItemsQuery = `
      SELECT
        pad.id,
        pad.purchase_approval_id,
        pa.approve_code,
        pad.purchase_plan_id,
        pad.usage_plan_flag,
        pad.line_number,
        pad.status as detail_status,
        pad.proposed_quantity::float8 AS proposed_quantity,
        pad.proposed_amount,
        pad.approved_quantity::float8 AS approved_quantity,
        pad.approved_amount,
        pad.remarks,
        pad.created_at as detail_created_at,
        pad.updated_at as detail_updated_at,
        pad.version as detail_version,
        COALESCE(pad.product_name, p.name) AS product_name,
        COALESCE(pad.product_code, p.code) AS product_code,
        category_master.category_code AS category_code,
        COALESCE(category_master.category, p.category) AS category,
        p.type AS product_type,
        p.subtype AS product_subtype,
        COALESCE(pad.approved_quantity, pad.proposed_quantity, 0)::float8 AS requested_quantity,
        p.unit AS unit,
        COALESCE(
          pad.cal_unit_price,
          CASE
            WHEN COALESCE(pad.approved_quantity, pad.proposed_quantity, 0) > 0
              THEN ROUND(
                COALESCE(pad.proposed_amount, pad.approved_amount, 0)::numeric
                / COALESCE(pad.approved_quantity, pad.proposed_quantity, 0),
                2
              )
            ELSE 0
          END
        )::float8 AS price_per_unit,
        COALESCE(pad.proposed_amount, pad.approved_amount, 0)::float8 as total_value,
        COALESCE(pad.budget_year, pa.budget_year) as plan_budget_year,
        pad.requesting_dept_text as usage_plan_dept
      FROM public.purchase_approval_detail pad
      INNER JOIN public.purchase_approval pa ON pa.id = pad.purchase_approval_id
      LEFT JOIN public.product p ON p.code = pad.product_code
      LEFT JOIN LATERAL (
        SELECT c.category_code, c.category
        FROM public.category c
        WHERE c.category = p.category
          AND COALESCE(c.category_code, '') <> ''
        ORDER BY c.category_code ASC
        LIMIT 1
      ) category_master ON true
      WHERE pad.purchase_approval_id = ANY($1::bigint[])
      ORDER BY pad.purchase_approval_id, pad.line_number
    `;

    const [mainResult, countResult] = await Promise.all([
      pgQuery(mainQuery, pageParams),
      pgQuery(`SELECT COUNT(*)::int AS count FROM public.purchase_approval pa ${whereSql}`, params),
    ]);
    const subItemsResult = await pgQuery(subItemsQuery, [mainResult.rows.map((approval) => approval.id)]);

    const subItemsByApproval = subItemsResult.rows.reduce((acc, item) => {
      (acc[item.purchase_approval_id] ??= []).push(item);
      return acc;
    }, {} as Record<number, any[]>);

    const items = mainResult.rows.map(approval => ({
      ...approval,
      sub_items: subItemsByApproval[approval.id] || []
    }));
    const totalCount = countResult.rows[0]?.count || 0;

    if (!hasPagination) {
      return apiSuccess(items, undefined, totalCount, 200);
    }

    return apiSuccess(items, undefined, totalCount, 200, {
      page: currentPage,
      page_size: currentPageSize
    });

  } catch (error) {
    console.error('Error fetching purchase approvals grouped:', error);
    return apiError('Failed to fetch purchase approvals');
  }
}
