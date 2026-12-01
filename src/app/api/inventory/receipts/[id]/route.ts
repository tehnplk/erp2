import { NextRequest } from 'next/server';
import { pgPool, pgQuery } from '@/lib/pg';
import { apiError, apiSuccess } from '@/lib/api-response';
import { applyLotDeltas, InventoryIssueRuleError, knownInventoryError, type LotDelta } from '@/lib/inventory-issue';
import { invalidateCaches } from '@/lib/redis';
import { validateRequest } from '@/lib/validation/validate';
import { idParamSchema, updateInventoryReceiptSchema } from '@/lib/validation/schemas';

type ReceiptItemRow = {
  product_id: number;
  lot_no: string;
  received_qty: number;
  total_price: number;
};

const reverseDelta = (item: ReceiptItemRow): LotDelta => ({
  product_id: item.product_id,
  lot_no: item.lot_no,
  qty_delta: -Number(item.received_qty),
  value_delta: -Number(item.total_price),
});

export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const params = await context.params;
    const idValidation = idParamSchema.safeParse(params);
    if (!idValidation.success) return apiError('Invalid id parameter', 400);
    const { id } = idValidation.data;

    const receiptResult = await pgQuery<{
      id: number;
      receipt_no: string;
      receipt_type: 'OPENING_BALANCE' | 'DELIVERY_NOTE';
      receipt_date: string;
      delivery_note_no: string | null;
      note: string | null;
      created_at: string;
    }>(
      `SELECT
         id,
         receipt_no,
         receipt_type,
         receipt_date::text,
         delivery_note_no,
         note,
         created_at::text
       FROM public.inventory_receipt
       WHERE id = $1
       LIMIT 1`,
      [id]
    );

    const receipt = receiptResult.rows[0];
    if (!receipt) {
      return apiError('Receipt not found', 404);
    }

    const itemsResult = await pgQuery<{
      id: number;
      product_id: number;
      product_code: string;
      product_name: string;
      product_unit: string | null;
      lot_no: string;
      received_qty: number;
      total_price: number;
      unit_price: number;
    }>(
      `SELECT
         ri.id,
         ri.product_id,
         p.code AS product_code,
         p.name AS product_name,
         p.unit AS product_unit,
         ri.lot_no,
         ri.received_qty::float8,
         ri.total_price::float8,
         ri.unit_price::float8
       FROM public.inventory_receipt_item ri
       INNER JOIN public.product p ON p.id = ri.product_id
       WHERE ri.receipt_id = $1
       ORDER BY ri.id ASC`,
      [id]
    );

    return apiSuccess({
      receipt,
      items: itemsResult.rows,
    });
  } catch (error) {
    console.error('Error loading inventory receipt detail:', error);
    return apiError('Failed to load inventory receipt detail');
  }
}

export async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const client = await pgPool.connect();
  const query = (text: string, params?: unknown[]) => client.query(text, params);
  let inTransaction = false;

  try {
    const params = await context.params;
    const idValidation = idParamSchema.safeParse(params);
    if (!idValidation.success) return apiError('Invalid id parameter', 400);
    const { id } = idValidation.data;

    const body = await request.json();
    const validation = await validateRequest(updateInventoryReceiptSchema, body);
    if (!validation.success) {
      return validation.error;
    }

    const { receipt_type, receipt_date, delivery_note_no, note, items } = validation.data;

    await client.query('BEGIN');
    inTransaction = true;

    const receiptResult = await client.query<{ id: number }>(
      `SELECT id
       FROM public.inventory_receipt
       WHERE id = $1
       FOR UPDATE`,
      [id]
    );
    if (receiptResult.rowCount === 0) {
      throw new InventoryIssueRuleError('Receipt not found', 404);
    }

    const oldItemsResult = await client.query<ReceiptItemRow>(
      `SELECT product_id, lot_no, received_qty::float8, total_price::float8
       FROM public.inventory_receipt_item
       WHERE receipt_id = $1`,
      [id]
    );
    const deltas = oldItemsResult.rows.map(reverseDelta);

    await client.query(`DELETE FROM public.inventory_receipt_item WHERE receipt_id = $1`, [id]);

    await client.query(
      `UPDATE public.inventory_receipt
       SET
         receipt_type = $2,
         receipt_date = $3,
         delivery_note_no = $4,
         note = $5,
         updated_at = now()
       WHERE id = $1`,
      [
        id,
        receipt_type,
        receipt_date,
        receipt_type === 'DELIVERY_NOTE' ? delivery_note_no?.trim() ?? null : null,
        note?.trim() || null,
      ]
    );

    for (const item of items) {
      const productResult = await client.query<{ id: number }>(
        `SELECT id
         FROM public.product
         WHERE code = $1
         LIMIT 1`,
        [item.product_code.trim()]
      );
      const product = productResult.rows[0];
      if (!product) {
        throw new InventoryIssueRuleError(`Product code not found: ${item.product_code}`);
      }

      const qty = Number(item.received_qty);
      const totalPrice = Number(item.total_price);
      const unitPrice = qty === 0 ? 0 : Number((totalPrice / qty).toFixed(4));

      await client.query(
        `INSERT INTO public.inventory_receipt_item
           (receipt_id, product_id, lot_no, received_qty, total_price, unit_price)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, product.id, item.lot_no.trim(), qty, totalPrice, unitPrice]
      );

      deltas.push({ product_id: product.id, lot_no: item.lot_no.trim(), qty_delta: qty, value_delta: totalPrice });
    }

    await applyLotDeltas(query, deltas);
    await client.query('COMMIT');
    inTransaction = false;
    await invalidateCaches();
    return apiSuccess({ id }, 'Inventory receipt updated successfully');
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    console.error('Error updating inventory receipt:', error);
    const known = knownInventoryError(error);
    return apiError(
      known?.message ?? (error instanceof Error ? error.message : 'Failed to update inventory receipt'),
      known?.status ?? 500
    );
  } finally {
    client.release();
  }
}

export async function DELETE(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const client = await pgPool.connect();
  const query = (text: string, params?: unknown[]) => client.query(text, params);
  let inTransaction = false;

  try {
    const params = await context.params;
    const idValidation = idParamSchema.safeParse(params);
    if (!idValidation.success) return apiError('Invalid id parameter', 400);
    const { id } = idValidation.data;

    await client.query('BEGIN');
    inTransaction = true;

    const receiptResult = await client.query<{ id: number }>(
      `SELECT id
       FROM public.inventory_receipt
       WHERE id = $1
       FOR UPDATE`,
      [id]
    );
    if (receiptResult.rowCount === 0) {
      throw new InventoryIssueRuleError('Receipt not found', 404);
    }

    const oldItemsResult = await client.query<ReceiptItemRow>(
      `SELECT product_id, lot_no, received_qty::float8, total_price::float8
       FROM public.inventory_receipt_item
       WHERE receipt_id = $1`,
      [id]
    );

    await applyLotDeltas(query, oldItemsResult.rows.map(reverseDelta));
    await client.query(`DELETE FROM public.inventory_receipt_item WHERE receipt_id = $1`, [id]);
    await client.query(`DELETE FROM public.inventory_receipt WHERE id = $1`, [id]);

    await client.query('COMMIT');
    inTransaction = false;
    await invalidateCaches();
    return apiSuccess({ id }, 'Inventory receipt deleted successfully');
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    console.error('Error deleting inventory receipt:', error);
    const known = knownInventoryError(error);
    return apiError(
      known?.message ?? (error instanceof Error ? error.message : 'Failed to delete inventory receipt'),
      known?.status ?? 500
    );
  } finally {
    client.release();
  }
}
