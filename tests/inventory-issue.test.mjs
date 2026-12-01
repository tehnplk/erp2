import test from 'node:test';
import assert from 'node:assert/strict';

import {
  InventoryIssueRuleError,
  applyLotDeltas,
  canIssueForDepartment,
  diffIssueLines,
  insertIssueHeader,
  knownInventoryError,
  reduceStockLot,
  restoreStockLot,
  validateIssueQuota,
} from '../src/lib/inventory-issue.ts';

const advisoryLock = [/pg_advisory_xact_lock/, () => ({ rows: [] })];

function scriptedQuery(responders) {
  const calls = [];
  const query = async (text, params) => {
    calls.push({ text, params });
    const responder = responders.find(([pattern]) => pattern.test(text));
    if (!responder) throw new Error(`unexpected query: ${text}`);
    return responder[1](params);
  };
  return { query, calls };
}

function quotaQuery({ approved, issued, department = [{ department_code: 'D01' }] }) {
  return scriptedQuery([
    advisoryLock,
    [/FROM public\.department WHERE id/, () => ({ rows: department })],
    [/FROM public\.inventory_stock_lot isl/, () => ({
      rows: [
        { stock_lot_id: 11, product_code: 'P-A' },
        { stock_lot_id: 12, product_code: 'P-A' },
        { stock_lot_id: 21, product_code: 'P-B' },
      ],
    })],
    [/FROM public\.usage_plan up/, () => ({
      rows: Object.entries(approved).map(([product_code, approved_quota]) => ({ product_code, approved_quota })),
    })],
    [/FROM public\.inventory_issue_item iit/, () => ({
      rows: Object.entries(issued).map(([product_code, issued_qty]) => ({ product_code, issued_qty })),
    })],
  ]);
}

const items = [
  { stock_lot_id: 11, issued_qty: 3 },
  { stock_lot_id: 12, issued_qty: 2 },
  { stock_lot_id: 21, issued_qty: 1 },
];

test('validateIssueQuota passes when every product fits its remaining quota', async () => {
  const { query } = quotaQuery({ approved: { 'P-A': 10, 'P-B': 1 }, issued: { 'P-A': 5 } });
  await validateIssueQuota(query, { requestingDepartmentId: 7, issueDate: '2026-10-05', items });
});

test('validateIssueQuota sums lots of one product and rejects when over quota', async () => {
  const { query } = quotaQuery({ approved: { 'P-A': 10, 'P-B': 1 }, issued: { 'P-A': '6' } });
  await assert.rejects(
    () => validateIssueQuota(query, { requestingDepartmentId: 7, issueDate: '2026-10-05', items }),
    (error) => {
      assert.ok(error instanceof InventoryIssueRuleError);
      assert.equal(error.message, 'สินค้า P-A เบิกเกินโควต้าปีงบ 2570 (โควต้า 10, เบิกแล้ว 6, ขอเบิก 5)');
      return true;
    }
  );
});

test('validateIssueQuota treats a product with no usage plan as zero quota', async () => {
  const { query } = quotaQuery({ approved: { 'P-A': 10 }, issued: {} });
  await assert.rejects(
    () => validateIssueQuota(query, { requestingDepartmentId: 7, issueDate: '2026-10-05', items }),
    /สินค้า P-B เบิกเกินโควต้า/
  );
});

test('validateIssueQuota forwards excludeIssueId and budget year to the issued-qty query', async () => {
  const { query, calls } = quotaQuery({ approved: { 'P-A': 10, 'P-B': 1 }, issued: {} });
  await validateIssueQuota(query, { requestingDepartmentId: 7, issueDate: '2026-10-05', items, excludeIssueId: 99 });
  const issuedCall = calls.find((call) => /FROM public\.inventory_issue_item iit/.test(call.text));
  assert.deepEqual(issuedCall.params, [7, ['P-A', 'P-B'], 2570, 99]);
  assert.match(issuedCall.text, /EXTRACT\(MONTH FROM ii\.issue_date\) >= 10/);

  const { query: query2, calls: calls2 } = quotaQuery({ approved: { 'P-A': 10, 'P-B': 1 }, issued: {} });
  await validateIssueQuota(query2, { requestingDepartmentId: 7, issueDate: '2026-10-05', items });
  assert.equal(calls2.find((call) => /FROM public\.inventory_issue_item iit/.test(call.text)).params[3], null);
});

test('validateIssueQuota serializes per department, product and budget year before reading issued sums', async () => {
  const { query, calls } = quotaQuery({ approved: { 'P-A': 10, 'P-B': 1 }, issued: {} });
  await validateIssueQuota(query, {
    requestingDepartmentId: 7,
    issueDate: '2026-10-05',
    items: [{ stock_lot_id: 21, issued_qty: 1 }, { stock_lot_id: 11, issued_qty: 1 }],
  });
  const lockCalls = calls.filter((call) => /pg_advisory_xact_lock/.test(call.text));
  assert.deepEqual(lockCalls.map((call) => call.params), [
    ['inventory-issue-quota:7:P-A:2570'],
    ['inventory-issue-quota:7:P-B:2570'],
  ]);
  const lastLock = calls.lastIndexOf(lockCalls[1]);
  const issuedRead = calls.findIndex((call) => /FROM public\.inventory_issue_item iit/.test(call.text));
  assert.ok(lastLock < issuedRead, 'locks are taken before the issued sum is read');
});

test('validateIssueQuota compares decimal quantities without float drift', async () => {
  const { query } = quotaQuery({ approved: { 'P-A': 0.3 }, issued: {} });
  await validateIssueQuota(query, {
    requestingDepartmentId: 7,
    issueDate: '2026-10-05',
    items: [{ stock_lot_id: 11, issued_qty: 0.1 }, { stock_lot_id: 12, issued_qty: 0.2 }],
  });
});

test('validateIssueQuota rejects an unknown department as a rule violation', async () => {
  const { query } = quotaQuery({ approved: {}, issued: {}, department: [] });
  await assert.rejects(
    () => validateIssueQuota(query, { requestingDepartmentId: 7, issueDate: '2026-10-05', items }),
    (error) => error instanceof InventoryIssueRuleError && error.message === 'ไม่พบหน่วยงานที่ระบุ'
  );
});

test('validateIssueQuota rejects an unknown lot as a rule violation', async () => {
  const { query } = quotaQuery({ approved: {}, issued: {} });
  await assert.rejects(
    () => validateIssueQuota(query, { requestingDepartmentId: 7, issueDate: '2026-10-05', items: [{ stock_lot_id: 404, issued_qty: 1 }] }),
    (error) => error instanceof InventoryIssueRuleError && error.message === 'ไม่พบข้อมูลล็อตสินค้า 404'
  );
});

function fiscalYearQuotaQuery({ approvedByYear, issuedByYear }) {
  return scriptedQuery([
    advisoryLock,
    [/FROM public\.department WHERE id/, () => ({ rows: [{ department_code: 'D01' }] })],
    [/FROM public\.inventory_stock_lot isl/, () => ({ rows: [{ stock_lot_id: 11, product_code: 'P-A' }] })],
    [/FROM public\.usage_plan up/, (params) => ({
      rows: [{ product_code: 'P-A', approved_quota: approvedByYear[params[1]] ?? 0 }],
    })],
    [/FROM public\.inventory_issue_item iit/, (params) => ({
      rows: [{ product_code: 'P-A', issued_qty: issuedByYear[params[2]] ?? 0 }],
    })],
  ]);
}

test('validateIssueQuota checks the fiscal year of the issue date, not a fixed year', async () => {
  const fiscalData = { approvedByYear: { 2569: 3, 2570: 10 }, issuedByYear: { 2569: 3, 2570: 0 } };
  const lines = [{ stock_lot_id: 11, issued_qty: 2 }];

  const { query: octoberQuery } = fiscalYearQuotaQuery(fiscalData);
  await validateIssueQuota(octoberQuery, { requestingDepartmentId: 7, issueDate: '2026-10-05', items: lines });

  const { query: septemberQuery } = fiscalYearQuotaQuery(fiscalData);
  await assert.rejects(
    () => validateIssueQuota(septemberQuery, { requestingDepartmentId: 7, issueDate: '2026-09-30', items: lines }),
    (error) => error instanceof InventoryIssueRuleError
      && error.message === 'สินค้า P-A เบิกเกินโควต้าปีงบ 2569 (โควต้า 3, เบิกแล้ว 3, ขอเบิก 2)'
  );
});

test('validateIssueQuota rejects an unparseable issue date as a rule violation', async () => {
  const { query } = quotaQuery({ approved: {}, issued: {} });
  await assert.rejects(
    () => validateIssueQuota(query, { requestingDepartmentId: 7, issueDate: 'not-a-date', items }),
    InventoryIssueRuleError
  );
});

function issueTableQuery() {
  let sequence = 40;
  const rows = [];
  const { query } = scriptedQuery([
    [/nextval\(pg_get_serial_sequence\('public\.inventory_issue', 'id'\)\)/, () => ({ rows: [{ id: ++sequence }] })],
    [/INSERT INTO public\.inventory_issue /, (params) => {
      const [id, issue_no, issue_date, requesting_department_id, note] = params;
      if (rows.some((row) => row.issue_no === issue_no)) throw new Error('duplicate issue_no');
      rows.push({ id, issue_no, issue_date, requesting_department_id, note });
      return { rows: [], rowCount: 1 };
    }],
  ]);
  return { query, rows };
}

test('insertIssueHeader gives issues created in the same second distinct numbers tied to their ids', async () => {
  const { query, rows } = issueTableQuery();
  const sameSecond = new Date('2026-11-16T03:04:05.123Z');
  const header = { issueDate: '2026-11-16', requestingDepartmentId: 7, note: null };

  const first = await insertIssueHeader(query, header, sameSecond);
  const second = await insertIssueHeader(query, header, new Date('2026-11-16T03:04:05.987Z'));

  assert.deepEqual(first, { id: 41, issue_no: 'ISS-20261116030405-41' });
  assert.deepEqual(second, { id: 42, issue_no: 'ISS-20261116030405-42' });
  assert.deepEqual(rows.map((row) => [row.id, row.issue_no]), [[41, 'ISS-20261116030405-41'], [42, 'ISS-20261116030405-42']]);
});

function lotQuery(lotRows, updateRowCount = 1) {
  return scriptedQuery([
    [/^\s*SELECT[\s\S]*FROM public\.inventory_stock_lot/, () => ({ rows: lotRows })],
    [/UPDATE public\.inventory_stock_lot/, () => ({ rows: [], rowCount: updateRowCount })],
  ]);
}

test('reduceStockLot prices the line from the lot average and decrements the lot', async () => {
  const { query, calls } = lotQuery([{ id: 5, qty_on_hand: 10, total_value: 123.46, avg_unit_price: 12.3456 }]);
  const result = await reduceStockLot(query, 5, 3);
  assert.deepEqual(result, { unitPrice: 12.3456, lineValue: 37.04 });
  assert.deepEqual(calls[1].params, [5, 3, 37.04]);
  assert.match(calls[1].text, /qty_on_hand = qty_on_hand - \$2/);
});

test('reduceStockLot takes the whole remaining value when the issue empties the lot', async () => {
  const lot = { id: 5, qty_on_hand: 1000, total_value: 333.33, avg_unit_price: 0.3333 };

  const { query: emptyingQuery, calls: emptyingCalls } = lotQuery([lot]);
  assert.equal((await reduceStockLot(emptyingQuery, 5, 1000)).lineValue, 333.33);
  assert.deepEqual(emptyingCalls[1].params, [5, 1000, 333.33]);

  const { query: partialQuery } = lotQuery([lot]);
  assert.equal((await reduceStockLot(partialQuery, 5, 999)).lineValue, 332.97);
});

test('reduceStockLot issues decimal quantities', async () => {
  const { query } = lotQuery([{ id: 5, qty_on_hand: 2.5, total_value: 25, avg_unit_price: 10 }]);
  assert.deepEqual(await reduceStockLot(query, 5, 1.25), { unitPrice: 10, lineValue: 12.5 });
});

test('reduceStockLot rejects issuing more than the lot holds', async () => {
  const { query, calls } = lotQuery([{ id: 5, qty_on_hand: 2, avg_unit_price: 1 }]);
  await assert.rejects(
    () => reduceStockLot(query, 5, 3),
    (error) => error instanceof InventoryIssueRuleError && error.message === 'ไม่สามารถเบิกเกินคงเหลือของล็อต 5'
  );
  assert.equal(calls.length, 1);
});

test('reduceStockLot rejects a missing lot as a rule violation', async () => {
  const { query } = lotQuery([]);
  await assert.rejects(() => reduceStockLot(query, 5, 1), InventoryIssueRuleError);
});

test('reduceStockLot reports a lost update as an unexpected error', async () => {
  const { query } = lotQuery([{ id: 5, qty_on_hand: 10, total_value: 10, avg_unit_price: 1 }], 0);
  await assert.rejects(
    () => reduceStockLot(query, 5, 1),
    (error) => !(error instanceof InventoryIssueRuleError) && error.message === 'ไม่สามารถอัปเดตล็อต 5 ได้'
  );
});

test('restoreStockLot adds quantity and value back to the lot', async () => {
  const { query, calls } = lotQuery([{ id: 5 }]);
  await restoreStockLot(query, 5, 4, 49.38);
  assert.deepEqual(calls[1].params, [5, 4, 49.38]);
  assert.match(calls[1].text, /qty_on_hand = qty_on_hand \+ \$2/);
  assert.match(calls[1].text, /total_value = total_value \+ \$3/);
});

test('restoreStockLot rejects a missing lot without updating', async () => {
  const { query, calls } = lotQuery([]);
  await assert.rejects(() => restoreStockLot(query, 5, 4, 49.38), InventoryIssueRuleError);
  assert.equal(calls.length, 1);
});

test('diffIssueLines keeps unchanged lines and re-applies only changed, added and removed ones', () => {
  const current = [
    { id: 1, stock_lot_id: 11, issued_qty: 3, total_value: 30 },
    { id: 2, stock_lot_id: 12, issued_qty: 2, total_value: 20 },
    { id: 3, stock_lot_id: 13, issued_qty: 1.5, total_value: 15 },
  ];
  const { removed, added } = diffIssueLines(current, [
    { stock_lot_id: 11, issued_qty: 3 },
    { stock_lot_id: 12, issued_qty: 5 },
    { stock_lot_id: 21, issued_qty: 1 },
  ]);
  assert.deepEqual(removed.map((line) => line.id), [2, 3]);
  assert.deepEqual(added, [{ stock_lot_id: 12, issued_qty: 5 }, { stock_lot_id: 21, issued_qty: 1 }]);

  const deleteOnly = diffIssueLines(current, [{ stock_lot_id: 11, issued_qty: 3 }, { stock_lot_id: 13, issued_qty: 1.5 }]);
  assert.deepEqual(deleteOnly.removed.map((line) => line.id), [2]);
  assert.deepEqual(deleteOnly.added, [], 'deleting a line adds nothing to quota-check');
});

function stockLotTable(lots) {
  return scriptedQuery([
    [/FROM public\.inventory_stock_lot\s+WHERE \(product_id, lot_no\)/, () => ({ rows: lots })],
    [/UPDATE public\.inventory_stock_lot/, () => ({ rows: [], rowCount: 1 })],
    [/INSERT INTO public\.inventory_stock_lot/, () => ({ rows: [], rowCount: 1 })],
    [/DELETE FROM public\.inventory_stock_lot/, () => ({ rows: [], rowCount: 0 })],
  ]);
}

test('applyLotDeltas lets an issued lot change while it keeps enough on hand', async () => {
  const { query, calls } = stockLotTable([{ id: 9, product_id: 1, lot_no: 'L1', qty_on_hand: 5, total_value: 50 }]);
  await applyLotDeltas(query, [
    { product_id: 1, lot_no: 'L1', qty_delta: -10, value_delta: -100 },
    { product_id: 1, lot_no: 'L1', qty_delta: 12, value_delta: 120 },
  ]);
  const updates = calls.filter((call) => /UPDATE public\.inventory_stock_lot/.test(call.text));
  assert.deepEqual(updates.map((call) => call.params), [[9, 2, 20]]);
  assert.match(calls[0].text, /ORDER BY id\s+FOR UPDATE/);
});

test('applyLotDeltas refuses to drop an issued lot below zero with a 409 rule error', async () => {
  const { query, calls } = stockLotTable([{ id: 9, product_id: 1, lot_no: 'L1', qty_on_hand: 5, total_value: 50 }]);
  await assert.rejects(
    () => applyLotDeltas(query, [{ product_id: 1, lot_no: 'L1', qty_delta: -10, value_delta: -100 }]),
    (error) => error instanceof InventoryIssueRuleError && error.status === 409 && /L1/.test(error.message)
  );
  assert.equal(calls.filter((call) => /UPDATE public\.inventory_stock_lot/.test(call.text)).length, 0);
});

test('applyLotDeltas refuses an edit that leaves value on an empty lot', async () => {
  const { query } = stockLotTable([{ id: 9, product_id: 1, lot_no: 'L1', qty_on_hand: 10, total_value: 20 }]);
  await assert.rejects(
    () => applyLotDeltas(query, [{ product_id: 1, lot_no: 'L1', qty_delta: -10, value_delta: -10 }]),
    (error) => error instanceof InventoryIssueRuleError && error.status === 409
  );
});

test('applyLotDeltas creates a missing lot for a receipt and only deletes lots it empties', async () => {
  const { query, calls } = stockLotTable([{ id: 9, product_id: 1, lot_no: 'L1', qty_on_hand: 4, total_value: 8 }]);
  await applyLotDeltas(query, [
    { product_id: 1, lot_no: 'L1', qty_delta: -4, value_delta: -8 },
    { product_id: 2, lot_no: 'NEW', qty_delta: 3, value_delta: 30 },
  ]);
  const deleteCall = calls.find((call) => /DELETE FROM public\.inventory_stock_lot/.test(call.text));
  assert.deepEqual(deleteCall.params, [9]);
  assert.match(deleteCall.text, /NOT EXISTS \(SELECT 1 FROM public\.inventory_issue_item/);
  assert.deepEqual(calls.find((call) => /INSERT INTO/.test(call.text)).params, [2, 'NEW', 3, 30]);
});

test('knownInventoryError maps rule errors and FK/unique violations to client errors', () => {
  assert.deepEqual(knownInventoryError(new InventoryIssueRuleError('x', 409)), { status: 409, message: 'x' });
  assert.equal(knownInventoryError(Object.assign(new Error('fk'), { code: '23503' })).status, 409);
  assert.equal(knownInventoryError(Object.assign(new Error('dup'), { code: '23505' })).status, 409);
  assert.equal(knownInventoryError(new Error('boom')), null);
});

test('canIssueForDepartment limits role User to their own department', () => {
  assert.equal(canIssueForDepartment({ role: 'User', departmentId: 3 }, 3), true);
  assert.equal(canIssueForDepartment({ role: 'User', departmentId: 3 }, 4), false);
  assert.equal(canIssueForDepartment({ role: 'User', departmentId: null }, 4), false);
  assert.equal(canIssueForDepartment(undefined, 4), false);
  assert.equal(canIssueForDepartment({ role: 'Manager', departmentId: 3 }, 4), true);
  assert.equal(canIssueForDepartment({ role: 'Admin' }, 4), true);
});
