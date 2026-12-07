import { NextRequest } from 'next/server';
import type { PoolClient } from 'pg';
import { pgPool } from '@/lib/pg';
import { receivableProductSql } from '@/lib/usage-plan';
import { apiError, apiSuccess } from '@/lib/api-response';
import { applyLotDeltas, InventoryIssueRuleError, knownInventoryError } from '@/lib/inventory-issue';
import { invalidateCaches } from '@/lib/redis';
import { validateRequest } from '@/lib/validation/validate';
import { idParamSchema, updateInventoryReceiptItemSchema } from '@/lib/validation/schemas';

// Locks the item's receipt header before the item itself, the same order the receipt routes use.
async function lockReceiptOfItem(client: PoolClient, receiptItemId: number) {
  const result = await client.query(
    `SELECT r.id
     FROM public.inventory_receipt r
     WHERE r.id = (SELECT ri.receipt_id FROM public.inventory_receipt_item ri WHERE ri.id = $1)
     FOR UPDATE`,
    [receiptItemId]
  );
  if (result.rowCount === 0) {
    throw new InventoryIssueRuleError('Receipt item not found', 404);
  }
}

export async function PUT(request: NextRequest, context: { params: Promise<{ itemId: string }> }) {
  const client = await pgPool.connect();
  const query = (text: string, params?: unknown[]) => client.query(text, params);
  let inTransaction = false;

  try {
    const params = await context.params;
    const idValidation = idParamSchema.safeParse({ id: params.itemId });
    if (!idValidation.success) return apiError('Invalid item id parameter', 400);
    const { id } = idValidation.data;

    const body = await request.json();
    const validation = await validateRequest(updateInventoryReceiptItemSchema, body);
    if (!validation.success) return validation.error;

    const { receipt_type, receipt_date, delivery_note_no, note, product_code, lot_no, received_qty, total_price } = validation.data;

    await client.query('BEGIN');
    inTransaction = true;
    await lockReceiptOfItem(client, id);

    const currentItemResult = await client.query<{
      receipt_item_id: number;
      receipt_id: number;
      old_product_id: number;
      old_lot_no: string;
      old_received_qty: number;
      old_total_price: number;
    }>(
      `SELECT
         ri.id AS receipt_item_id,
         ri.receipt_id,
         ri.product_id AS old_product_id,
         ri.lot_no AS old_lot_no,
         ri.received_qty::float8 AS old_received_qty,
         ri.total_price::float8 AS old_total_price
       FROM public.inventory_receipt_item ri
       WHERE ri.id = $1
       FOR UPDATE`,
      [id]
    );

    const currentItem = currentItemResult.rows[0];
    if (!currentItem) {
      throw new InventoryIssueRuleError('Receipt item not found', 404);
    }

    const productResult = await client.query<{ id: number }>(
      `SELECT id
       FROM public.product product
       WHERE code = $1
         AND ${receivableProductSql('product')}
       LIMIT 1`,
      [product_code.trim()]
    );

    const product = productResult.rows[0];
    if (!product) {
      throw new InventoryIssueRuleError(`Product code not found: ${product_code}`);
    }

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
        currentItem.receipt_id,
        receipt_type,
        receipt_date,
        receipt_type === 'DELIVERY_NOTE' ? delivery_note_no?.trim() ?? null : null,
        note?.trim() || null,
      ]
    );

    const unitPrice = Number(received_qty) === 0 ? 0 : Number((Number(total_price) / Number(received_qty)).toFixed(4));

    await client.query(
      `UPDATE public.inventory_receipt_item
       SET
         product_id = $2,
         lot_no = $3,
         received_qty = $4,
         total_price = $5,
         unit_price = $6
       WHERE id = $1`,
      [id, product.id, lot_no.trim(), Number(received_qty), Number(total_price), unitPrice]
    );

    await applyLotDeltas(query, [
      {
        product_id: currentItem.old_product_id,
        lot_no: currentItem.old_lot_no,
        qty_delta: -Number(currentItem.old_received_qty),
        value_delta: -Number(currentItem.old_total_price),
      },
      {
        product_id: product.id,
        lot_no: lot_no.trim(),
        qty_delta: Number(received_qty),
        value_delta: Number(total_price),
      },
    ]);

    await client.query('COMMIT');
    inTransaction = false;
    await invalidateCaches();

    return apiSuccess({ id, receipt_id: currentItem.receipt_id }, 'Inventory receipt item updated successfully');
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    console.error('Error updating inventory receipt item:', error);
    const known = knownInventoryError(error);
    return apiError(
      known?.message ?? (error instanceof Error ? error.message : 'Failed to update inventory receipt item'),
      known?.status ?? 500
    );
  } finally {
    client.release();
  }
}

export async function DELETE(_request: NextRequest, context: { params: Promise<{ itemId: string }> }) {
  const client = await pgPool.connect();
  const query = (text: string, params?: unknown[]) => client.query(text, params);
  let inTransaction = false;

  try {
    const params = await context.params;
    const idValidation = idParamSchema.safeParse({ id: params.itemId });
    if (!idValidation.success) return apiError('Invalid item id parameter', 400);
    const { id } = idValidation.data;

    await client.query('BEGIN');
    inTransaction = true;
    await lockReceiptOfItem(client, id);

    const itemResult = await client.query<{
      receipt_item_id: number;
      receipt_id: number;
      product_id: number;
      product_code: string;
      product_name: string;
      lot_no: string;
      received_qty: number;
      total_price: number;
    }>(
      `SELECT
         ri.id AS receipt_item_id,
         ri.receipt_id,
         ri.product_id,
         p.code AS product_code,
         p.name AS product_name,
         ri.lot_no,
         ri.received_qty::float8 AS received_qty,
         ri.total_price::float8 AS total_price
       FROM public.inventory_receipt_item ri
       INNER JOIN public.product p ON p.id = ri.product_id
       WHERE ri.id = $1
       FOR UPDATE OF ri`,
      [id]
    );

    const item = itemResult.rows[0];
    if (!item) {
      throw new InventoryIssueRuleError('Receipt item not found', 404);
    }

    await applyLotDeltas(query, [
      {
        product_id: item.product_id,
        lot_no: item.lot_no,
        qty_delta: -Number(item.received_qty),
        value_delta: -Number(item.total_price),
      },
    ]);

    await client.query(`DELETE FROM public.inventory_receipt_item WHERE id = $1`, [id]);

    const remainingResult = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM public.inventory_receipt_item WHERE receipt_id = $1`,
      [item.receipt_id]
    );
    if (Number(remainingResult.rows[0]?.count ?? 0) === 0) {
      await client.query(`DELETE FROM public.inventory_receipt WHERE id = $1`, [item.receipt_id]);
    }

    await client.query('COMMIT');
    inTransaction = false;
    await invalidateCaches();

    return apiSuccess(
      {
        id,
        receipt_id: item.receipt_id,
        product_code: item.product_code,
        product_name: item.product_name,
        lot_no: item.lot_no,
        received_qty: Number(item.received_qty),
      },
      'Inventory receipt item deleted successfully'
    );
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    console.error('Error deleting inventory receipt item:', error);
    const known = knownInventoryError(error);
    return apiError(
      known?.message ?? (error instanceof Error ? error.message : 'Failed to delete inventory receipt item'),
      known?.status ?? 500
    );
  } finally {
    client.release();
  }
}
