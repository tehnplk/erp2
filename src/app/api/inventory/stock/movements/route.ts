import { NextRequest } from 'next/server';
import { apiError, apiSuccess } from '@/lib/api-response';
import { pgQuery } from '@/lib/pg';

type StockMovementRow = {
  kind: 'RECEIPT' | 'ISSUE';
  line_id: number;
  doc_id: number;
  doc_no: string;
  doc_date: string;
  receipt_type: 'OPENING_BALANCE' | 'DELIVERY_NOTE' | null;
  delivery_note_no: string | null;
  receipt_note: string | null;
  department_name: string | null;
  lot_no: string;
  qty: number;
  value: number;
  balance: number;
  has_issue_history: boolean;
};

// Receipts and issues of one product in date order, with the running on-hand balance.
// On the same date, receipts come before issues so the balance never dips below zero.
// has_issue_history marks receipt lines whose lot was issued from, which the receipt-item
// API refuses to edit or delete.
export async function GET(request: NextRequest) {
  const productId = Number(new URL(request.url).searchParams.get('product_id'));
  if (!Number.isInteger(productId) || productId <= 0) {
    return apiError('product_id ไม่ถูกต้อง', 400);
  }

  try {
    const result = await pgQuery<StockMovementRow>(
      `WITH movement AS (
         SELECT 'RECEIPT'::text AS kind, ri.id AS line_id, r.id AS doc_id, r.receipt_no AS doc_no,
                r.receipt_date AS doc_date, r.receipt_type, r.delivery_note_no, r.note AS receipt_note,
                NULL::text AS department_name, ri.lot_no, ri.received_qty AS qty, ri.total_price AS value,
                0 AS kind_order,
                EXISTS (
                  SELECT 1
                  FROM public.inventory_stock_lot isl
                  JOIN public.inventory_issue_item iit ON iit.stock_lot_id = isl.id
                  WHERE isl.product_id = ri.product_id AND isl.lot_no = ri.lot_no
                ) AS has_issue_history
         FROM public.inventory_receipt_item ri
         JOIN public.inventory_receipt r ON r.id = ri.receipt_id
         WHERE ri.product_id = $1
         UNION ALL
         SELECT 'ISSUE', iit.id, i.id, i.issue_no, i.issue_date, NULL, NULL, NULL, d.name, isl.lot_no,
                -iit.issued_qty, -iit.total_value, 1, false
         FROM public.inventory_issue_item iit
         JOIN public.inventory_issue i ON i.id = iit.issue_id
         JOIN public.inventory_stock_lot isl ON isl.id = iit.stock_lot_id
         LEFT JOIN public.department d ON d.id = i.requesting_department_id
         WHERE isl.product_id = $1
       )
       SELECT kind, line_id, doc_id, doc_no, doc_date::text AS doc_date, receipt_type, delivery_note_no,
              receipt_note, department_name, lot_no, abs(qty)::float8 AS qty, abs(value)::float8 AS value,
              sum(qty) OVER (ORDER BY doc_date, kind_order, line_id)::float8 AS balance, has_issue_history
       FROM movement
       ORDER BY doc_date, kind_order, line_id`,
      [productId]
    );
    return apiSuccess(result.rows);
  } catch (error) {
    console.error('Error fetching stock movements:', error);
    return apiError('Failed to fetch stock movements');
  }
}
