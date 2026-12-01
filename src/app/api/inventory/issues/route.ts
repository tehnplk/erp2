import { NextRequest } from 'next/server';
import { auth } from '@/auth';
import { apiError, apiForbidden, apiSuccess } from '@/lib/api-response';
import {
  canIssueForDepartment,
  insertIssueHeader,
  knownInventoryError,
  lockStockLots,
  reduceStockLot,
  validateIssueQuota,
} from '@/lib/inventory-issue';
import { pgPool, pgQuery } from '@/lib/pg';
import { invalidateCaches } from '@/lib/redis';
import { validateQuery, validateRequest } from '@/lib/validation/validate';
import { createInventoryIssueSchema, inventoryIssueQuerySchema } from '@/lib/validation/schemas';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const queryValidation = validateQuery(inventoryIssueQuerySchema, searchParams);
    if (!queryValidation.success) return queryValidation.error;

    const {
      requesting_department_id,
      search,
      order_by = 'issue_date',
      sort_order = 'desc',
      page = 1,
      page_size = 20,
    } = queryValidation.data;

    const whereClauses: string[] = [];
    const params: Array<string | number> = [];

    if (search?.trim()) {
      params.push(`%${search.trim()}%`);
      const p = `$${params.length}`;
      whereClauses.push(`(
        ii.issue_no ILIKE ${p}
        OR COALESCE(ii.note, '') ILIKE ${p}
        OR EXISTS (
          SELECT 1
          FROM public.inventory_issue_item iit
          INNER JOIN public.inventory_stock_lot isl ON isl.id = iit.stock_lot_id
          INNER JOIN public.product p_item ON p_item.id = isl.product_id
          WHERE iit.issue_id = ii.id
            AND (p_item.code ILIKE ${p} OR p_item.name ILIKE ${p} OR isl.lot_no ILIKE ${p})
        )
      )`);
    }

    if (requesting_department_id) {
      params.push(requesting_department_id);
      whereClauses.push(`ii.requesting_department_id = $${params.length}`);
    }

    const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const orderMap: Record<string, string> = {
      issue_no: 'ii.issue_no',
      issue_date: 'ii.issue_date',
      requesting_department: 'd.name',
      total_items: 'COUNT(iit.id)',
      total_qty: 'COALESCE(SUM(iit.issued_qty), 0)',
      total_value: 'COALESCE(SUM(iit.total_value), 0)',
      note: 'ii.note',
      created_at: 'ii.created_at',
    };
    const safeOrderBy = orderMap[order_by] || 'ii.issue_date';
    const safeSortOrder = sort_order === 'asc' ? 'ASC' : 'DESC';
    const nullsClause = order_by === 'note' ? ' NULLS LAST' : '';
    const offset = (page - 1) * page_size;

    const [countResult, rowsResult] = await Promise.all([
      pgQuery<{ count: number }>(
        `
          SELECT COUNT(*)::int AS count
          FROM public.inventory_issue ii
          INNER JOIN public.department d ON d.id = ii.requesting_department_id
          ${whereSql}
        `,
        params
      ),
      pgQuery<{
        id: number;
        issue_no: string;
        issue_date: string;
        requesting_department_id: number;
        department_name: string;
        department_code: string;
        note: string | null;
        total_items: number;
        total_qty: string | number;
        total_value: string | number;
        created_at: string;
      }>(
        `
          SELECT
            ii.id,
            ii.issue_no,
            ii.issue_date::text,
            ii.requesting_department_id,
            d.name AS department_name,
            d.department_code,
            ii.note,
            COUNT(iit.id)::int AS total_items,
            COALESCE(SUM(iit.issued_qty), 0)::float8 AS total_qty,
            COALESCE(SUM(iit.total_value), 0)::float8 AS total_value,
            ii.created_at::text
          FROM public.inventory_issue ii
          INNER JOIN public.department d ON d.id = ii.requesting_department_id
          LEFT JOIN public.inventory_issue_item iit ON iit.issue_id = ii.id
          ${whereSql}
          GROUP BY ii.id, d.name, d.department_code
          ORDER BY ${safeOrderBy} ${safeSortOrder}${nullsClause}, ii.id DESC
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}
        `,
        [...params, page_size, offset]
      ),
    ]);

    return apiSuccess(rowsResult.rows, undefined, countResult.rows[0]?.count ?? 0, 200, { page, page_size });
  } catch (error) {
    console.error('Error listing inventory issues:', error);
    return apiError('Failed to list inventory issues');
  }
}

export async function POST(request: NextRequest) {
  const client = await pgPool.connect();
  const query = (text: string, params?: unknown[]) => client.query(text, params);
  let inTransaction = false;

  try {
    const body = await request.json();
    const validation = await validateRequest(createInventoryIssueSchema, body);
    if (!validation.success) return validation.error;

    const { issue_date, requesting_department_id, note, items } = validation.data;
    const session = await auth();
    if (!canIssueForDepartment(session?.user, requesting_department_id)) {
      return apiForbidden('ไม่มีสิทธิ์เบิกจ่ายให้หน่วยงานอื่น');
    }

    await client.query('BEGIN');
    inTransaction = true;
    await lockStockLots(query, items.map((item) => Number(item.stock_lot_id)));
    await validateIssueQuota(query, {
      requestingDepartmentId: Number(requesting_department_id),
      issueDate: issue_date,
      items: items.map((item) => ({ stock_lot_id: Number(item.stock_lot_id), issued_qty: Number(item.issued_qty) })),
    });

    const issue = await insertIssueHeader(query, {
      issueDate: issue_date,
      requestingDepartmentId: Number(requesting_department_id),
      note: note?.trim() || null,
    });
    for (const item of items) {
      const qty = Number(item.issued_qty);
      const reduced = await reduceStockLot(query, Number(item.stock_lot_id), qty);

      await client.query(
        `
          INSERT INTO public.inventory_issue_item
            (issue_id, stock_lot_id, issued_qty, unit_price, total_value)
          VALUES ($1, $2, $3, $4, $5)
        `,
        [
          issue.id,
          Number(item.stock_lot_id),
          qty,
          reduced.unitPrice,
          reduced.lineValue,
        ]
      );
    }

    await client.query('COMMIT');
    inTransaction = false;
    await invalidateCaches();

    return apiSuccess(
      {
        id: issue.id,
        issue_no: issue.issue_no,
      },
      'Inventory issue created successfully',
      undefined,
      201
    );
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    console.error('Error creating inventory issue:', error);
    const known = knownInventoryError(error);
    return apiError(
      known?.message ?? (error instanceof Error ? error.message : 'Failed to create inventory issue'),
      known?.status ?? 500
    );
  } finally {
    client.release();
  }
}
