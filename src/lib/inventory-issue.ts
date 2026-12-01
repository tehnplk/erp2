import { canActOnAnyDepartment } from './access-control.ts';
import { budgetYearOfDateString, budgetYearSql } from './budget-year.ts';
import { usagePlanQuotaSql } from './purchase-plan.ts';

export type InventoryQuery = (
  text: string,
  params?: unknown[]
) => Promise<{ rows: any[]; rowCount?: number | null }>;

export type IssueLineInput = { stock_lot_id: number; issued_qty: number };

export class InventoryIssueRuleError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'InventoryIssueRuleError';
    this.status = status;
  }
}

const cents = (value: number) => Math.round(value * 100);

export function knownInventoryError(error: unknown): { status: number; message: string } | null {
  if (error instanceof InventoryIssueRuleError) return { status: error.status, message: error.message };
  const code = (error as { code?: unknown } | null)?.code;
  if (code === '23503') return { status: 409, message: 'ข้อมูลที่อ้างอิงไม่มีอยู่หรือยังถูกใช้งานอยู่ กรุณารีเฟรชหน้าแล้วลองใหม่' };
  if (code === '23505') return { status: 409, message: 'ข้อมูลซ้ำกับรายการที่มีอยู่แล้ว กรุณาลองใหม่อีกครั้ง' };
  return null;
}

export function canIssueForDepartment(
  user: { role?: string | null; departmentId?: number | null } | null | undefined,
  departmentId: number
) {
  if (canActOnAnyDepartment(user?.role)) return true;
  return user?.departmentId != null && Number(user.departmentId) === Number(departmentId);
}

export function issueBudgetYear(issueDate: string) {
  try {
    return budgetYearOfDateString(issueDate);
  } catch {
    throw new InventoryIssueRuleError(`วันที่เบิกไม่ถูกต้อง: ${issueDate}`);
  }
}

export function quotaUsageColumnsSql(refs: {
  departmentId: string;
  productCode: string;
  productId: string;
  budgetYear: string;
}) {
  return `
    COALESCE((
      SELECT SUM(${usagePlanQuotaSql('up')})::int
      FROM public.department d_quota
      INNER JOIN public.usage_plan up
        ON up.requesting_dept_code = d_quota.department_code
      WHERE d_quota.id = ${refs.departmentId}
        AND up.product_code = ${refs.productCode}
        AND up.budget_year = ${refs.budgetYear}
    ), 0)::int AS current_budget_quota,
    COALESCE((
      SELECT SUM(iit_quota.issued_qty)::float8
      FROM public.inventory_issue_item iit_quota
      INNER JOIN public.inventory_issue ii_quota ON ii_quota.id = iit_quota.issue_id
      INNER JOIN public.inventory_stock_lot isl_quota ON isl_quota.id = iit_quota.stock_lot_id
      WHERE ii_quota.requesting_department_id = ${refs.departmentId}
        AND isl_quota.product_id = ${refs.productId}
        AND ${budgetYearSql('ii_quota.issue_date')} = ${refs.budgetYear}
    ), 0)::float8 AS issued_qty_current_budget_year`;
}

export function buildDocNo(prefix: string, now: Date, id: number) {
  return `${prefix}-${now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${id}`;
}

export async function insertIssueHeader(
  query: InventoryQuery,
  header: { issueDate: string; requestingDepartmentId: number; note: string | null },
  now: Date = new Date()
) {
  const nextIdResult = await query(
    `SELECT nextval(pg_get_serial_sequence('public.inventory_issue', 'id'))::int AS id`
  );
  const id: number = nextIdResult.rows[0].id;
  const issueNo = buildDocNo('ISS', now, id);
  await query(
    `
      INSERT INTO public.inventory_issue (id, issue_no, issue_date, requesting_department_id, note)
      OVERRIDING SYSTEM VALUE
      VALUES ($1, $2, $3, $4, $5)
    `,
    [id, issueNo, header.issueDate, header.requestingDepartmentId, header.note]
  );
  return { id, issue_no: issueNo };
}

export async function validateIssueQuota(
  query: InventoryQuery,
  params: {
    requestingDepartmentId: number;
    issueDate: string;
    items: IssueLineInput[];
    excludeIssueId?: number;
  }
) {
  const { requestingDepartmentId, issueDate, items, excludeIssueId } = params;
  const budgetYear = issueBudgetYear(issueDate);
  if (items.length === 0) return;

  const departmentResult = await query(
    `SELECT department_code FROM public.department WHERE id = $1 LIMIT 1`,
    [requestingDepartmentId]
  );
  const departmentCode: string | undefined = departmentResult.rows[0]?.department_code;
  if (!departmentCode) {
    throw new InventoryIssueRuleError('ไม่พบหน่วยงานที่ระบุ');
  }

  const lotIds = [...new Set(items.map((item) => Number(item.stock_lot_id)).filter((value) => Number.isFinite(value) && value > 0))];
  if (lotIds.length === 0) return;

  const lotRowsResult = await query(
    `
      SELECT isl.id AS stock_lot_id, p.code AS product_code
      FROM public.inventory_stock_lot isl
      INNER JOIN public.product p ON p.id = isl.product_id
      WHERE isl.id = ANY($1::int[])
    `,
    [lotIds]
  );
  const lotToProductCode = new Map<number, string>();
  for (const row of lotRowsResult.rows) {
    lotToProductCode.set(Number(row.stock_lot_id), row.product_code);
  }

  const requestedByProductCode = new Map<string, number>();
  for (const item of items) {
    const lotId = Number(item.stock_lot_id);
    const productCode = lotToProductCode.get(lotId);
    if (!productCode) {
      throw new InventoryIssueRuleError(`ไม่พบข้อมูลล็อตสินค้า ${lotId}`);
    }
    requestedByProductCode.set(productCode, cents((requestedByProductCode.get(productCode) ?? 0) + Number(item.issued_qty)) / 100);
  }

  const productCodes = [...requestedByProductCode.keys()].sort();

  for (const productCode of productCodes) {
    await query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
      `inventory-issue-quota:${requestingDepartmentId}:${productCode}:${budgetYear}`,
    ]);
  }

  const approvedQuotaResult = await query(
    `
      SELECT up.product_code, COALESCE(SUM(${usagePlanQuotaSql('up')}), 0)::float8 AS approved_quota
      FROM public.usage_plan up
      WHERE up.requesting_dept_code = $1
        AND up.budget_year = $2
        AND up.product_code = ANY($3::text[])
      GROUP BY up.product_code
    `,
    [departmentCode, budgetYear, productCodes]
  );
  const approvedQuotaByProductCode = new Map<string, number>();
  for (const row of approvedQuotaResult.rows) {
    approvedQuotaByProductCode.set(row.product_code, Number(row.approved_quota || 0));
  }

  const issuedQtyResult = await query(
    `
      SELECT p.code AS product_code, COALESCE(SUM(iit.issued_qty), 0)::float8 AS issued_qty
      FROM public.inventory_issue_item iit
      INNER JOIN public.inventory_issue ii ON ii.id = iit.issue_id
      INNER JOIN public.inventory_stock_lot isl ON isl.id = iit.stock_lot_id
      INNER JOIN public.product p ON p.id = isl.product_id
      WHERE ii.requesting_department_id = $1
        AND p.code = ANY($2::text[])
        AND ${budgetYearSql('ii.issue_date')} = $3
        AND ($4::int IS NULL OR ii.id <> $4)
      GROUP BY p.code
    `,
    [requestingDepartmentId, productCodes, budgetYear, excludeIssueId ?? null]
  );
  const issuedQtyByProductCode = new Map<string, number>();
  for (const row of issuedQtyResult.rows) {
    issuedQtyByProductCode.set(row.product_code, Number(row.issued_qty || 0));
  }

  for (const [productCode, requestedQty] of requestedByProductCode.entries()) {
    const approvedQuota = approvedQuotaByProductCode.get(productCode) ?? 0;
    const issuedQty = issuedQtyByProductCode.get(productCode) ?? 0;
    if (cents(requestedQty) > cents(approvedQuota) - cents(issuedQty)) {
      throw new InventoryIssueRuleError(
        `สินค้า ${productCode} เบิกเกินโควต้าปีงบ ${budgetYear} (โควต้า ${approvedQuota}, เบิกแล้ว ${issuedQty}, ขอเบิก ${requestedQty})`
      );
    }
  }
}

// Pairs each requested line with an identical existing line (same lot and qty); everything else
// is removed or added, so untouched lines keep their stored value.
export function diffIssueLines<T extends IssueLineInput>(current: T[], next: IssueLineInput[]) {
  const removed = [...current];
  const added: IssueLineInput[] = [];
  for (const line of next) {
    const index = removed.findIndex(
      (item) => Number(item.stock_lot_id) === Number(line.stock_lot_id) && cents(Number(item.issued_qty)) === cents(Number(line.issued_qty))
    );
    if (index >= 0) removed.splice(index, 1);
    else added.push(line);
  }
  return { removed, added };
}

export async function lockStockLots(query: InventoryQuery, stockLotIds: number[]) {
  const ids = [...new Set(stockLotIds.map(Number))];
  if (ids.length === 0) return;
  await query(
    `SELECT id FROM public.inventory_stock_lot WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`,
    [ids]
  );
}

export async function reduceStockLot(query: InventoryQuery, stockLotId: number, qty: number) {
  const lotResult = await query(
    `
      SELECT
        id,
        qty_on_hand::float8 AS qty_on_hand,
        total_value::float8 AS total_value,
        CASE
          WHEN qty_on_hand <= 0 THEN 0
          ELSE ROUND(total_value / qty_on_hand, 4)
        END::float8 AS avg_unit_price
      FROM public.inventory_stock_lot
      WHERE id = $1
      FOR UPDATE
    `,
    [stockLotId]
  );

  const lot = lotResult.rows[0];
  if (!lot) {
    throw new InventoryIssueRuleError(`Stock lot not found: ${stockLotId}`);
  }
  if (cents(Number(lot.qty_on_hand)) < cents(qty)) {
    throw new InventoryIssueRuleError(`ไม่สามารถเบิกเกินคงเหลือของล็อต ${stockLotId}`);
  }

  const unitPrice = Number(lot.avg_unit_price || 0);
  const lotValue = Number(lot.total_value || 0);
  const lineValue = cents(qty) === cents(Number(lot.qty_on_hand))
    ? lotValue
    : Math.min(Number((qty * unitPrice).toFixed(2)), lotValue);

  const updateResult = await query(
    `
      UPDATE public.inventory_stock_lot
      SET
        qty_on_hand = qty_on_hand - $2,
        total_value = total_value - $3,
        updated_at = now()
      WHERE id = $1
        AND qty_on_hand >= $2
      RETURNING id
    `,
    [stockLotId, qty, lineValue]
  );
  if (updateResult.rowCount === 0) {
    throw new Error(`ไม่สามารถอัปเดตล็อต ${stockLotId} ได้`);
  }

  return { unitPrice, lineValue };
}

export async function restoreStockLot(query: InventoryQuery, stockLotId: number, qty: number, totalValue: number) {
  const lotResult = await query(
    `SELECT id FROM public.inventory_stock_lot WHERE id = $1 FOR UPDATE`,
    [stockLotId]
  );
  if (!lotResult.rows[0]) {
    throw new InventoryIssueRuleError(`Stock lot not found: ${stockLotId}`);
  }

  await query(
    `
      UPDATE public.inventory_stock_lot
      SET
        qty_on_hand = qty_on_hand + $2,
        total_value = total_value + $3,
        updated_at = now()
      WHERE id = $1
    `,
    [stockLotId, qty, totalValue]
  );
}

export type LotDelta = { product_id: number; lot_no: string; qty_delta: number; value_delta: number };

// Applies receipt-side changes to stock lots. Deltas on the same lot are netted first, so an edit is
// judged by the lot's final state: a lot that was issued from may change as long as it keeps enough
// on hand and its remaining value stays consistent.
export async function applyLotDeltas(query: InventoryQuery, deltas: LotDelta[]) {
  const lotKey = (productId: number, lotNo: string) => JSON.stringify([Number(productId), lotNo]);
  const net = new Map<string, LotDelta>();
  for (const delta of deltas) {
    const key = lotKey(delta.product_id, delta.lot_no);
    const previous = net.get(key);
    net.set(key, {
      ...delta,
      qty_delta: cents((previous?.qty_delta ?? 0) + delta.qty_delta) / 100,
      value_delta: cents((previous?.value_delta ?? 0) + delta.value_delta) / 100,
    });
  }
  const changed = [...net.values()].filter((delta) => delta.qty_delta !== 0 || delta.value_delta !== 0);
  if (changed.length === 0) return;

  const lotResult = await query(
    `SELECT id, product_id, lot_no, qty_on_hand::float8 AS qty_on_hand, total_value::float8 AS total_value
     FROM public.inventory_stock_lot
     WHERE (product_id, lot_no) IN (SELECT * FROM unnest($1::int[], $2::text[]))
     ORDER BY id
     FOR UPDATE`,
    [changed.map((delta) => delta.product_id), changed.map((delta) => delta.lot_no)]
  );
  const lotByKey = new Map(lotResult.rows.map((row) => [lotKey(row.product_id, row.lot_no), row]));

  for (const delta of changed) {
    const lot = lotByKey.get(lotKey(delta.product_id, delta.lot_no));
    if (!lot) {
      if (delta.qty_delta < 0 || delta.value_delta < 0) {
        throw new InventoryIssueRuleError(`ไม่พบ LOT ${delta.lot_no} ในคลัง`, 409);
      }
      await query(
        `INSERT INTO public.inventory_stock_lot (product_id, lot_no, qty_on_hand, total_value)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (product_id, lot_no)
         DO UPDATE SET
           qty_on_hand = public.inventory_stock_lot.qty_on_hand + EXCLUDED.qty_on_hand,
           total_value = public.inventory_stock_lot.total_value + EXCLUDED.total_value,
           updated_at = now()`,
        [delta.product_id, delta.lot_no, delta.qty_delta, delta.value_delta]
      );
      continue;
    }

    const nextQty = cents(Number(lot.qty_on_hand) + delta.qty_delta);
    const nextValue = cents(Number(lot.total_value) + delta.value_delta);
    if (nextQty < 0) {
      throw new InventoryIssueRuleError(
        `LOT ${delta.lot_no} คงเหลือ ${Number(lot.qty_on_hand)} ไม่พอให้ลดยอดรับเข้า ${-delta.qty_delta} เพราะถูกเบิกจ่ายไปแล้วบางส่วน กรุณาลบหรือแก้ไขใบเบิกจ่ายที่เกี่ยวข้องก่อน`,
        409
      );
    }
    if (nextValue < 0 || (nextQty === 0 && nextValue !== 0)) {
      throw new InventoryIssueRuleError(
        `LOT ${delta.lot_no} ถูกเบิกจ่ายไปแล้ว การแก้ไขนี้ทำให้มูลค่าคงเหลือของ LOT ไม่ถูกต้อง กรุณาลบหรือแก้ไขใบเบิกจ่ายที่เกี่ยวข้องก่อน`,
        409
      );
    }

    await query(
      `UPDATE public.inventory_stock_lot
       SET qty_on_hand = qty_on_hand + $2, total_value = total_value + $3, updated_at = now()
       WHERE id = $1`,
      [lot.id, delta.qty_delta, delta.value_delta]
    );
    if (nextQty === 0) {
      await query(
        `DELETE FROM public.inventory_stock_lot isl
         WHERE isl.id = $1
           AND isl.qty_on_hand = 0
           AND isl.total_value = 0
           AND NOT EXISTS (SELECT 1 FROM public.inventory_issue_item iit WHERE iit.stock_lot_id = isl.id)`,
        [lot.id]
      );
    }
  }
}
