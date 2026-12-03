import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PurchaseApprovalError,
  approvalStatusFields,
  assertApprovalWithinQuota,
  createApprovalDocument,
  exceedsQuota,
  lineQuantity,
  pgConflictMessage,
  reactivatesApproval,
  remainingQuota,
  toDateOnly,
} from '../src/lib/purchase-approval.ts';
import { thaiBahtText } from '../src/lib/thai-baht-text.ts';

const statuses = [
  { code: '001', status: 'DRAFT' },
  { code: '002', status: 'PENDING' },
  { code: '003', status: 'APPROVED' },
  { code: '004', status: 'REJECTED' },
  { code: '005', status: 'CANCELLED' },
];

const now = new Date('2026-11-16T09:00:00Z');

const scriptedQuery = (plans) => {
  const calls = [];
  let nextDetailId = 500;
  const query = async (text, params = []) => {
    calls.push({ text, params });
    if (text.includes('FROM public.product p')) {
      return {
        rows: params[0].map((code) => ({
          code,
          name: `name ${code}`,
          category: 'ยา',
          purchase_department_id: 7,
          purchase_department_name: 'เภสัช',
        })),
      };
    }
    if (text.includes('FROM public.category')) return { rows: [{ category_code: 'MED' }] };
    if (text.includes('pg_advisory_xact_lock')) return { rows: [{}] };
    if (text.includes('FROM public.purchase_plan')) return { rows: plans };
    if (text.includes('MAX(doc_seq)')) return { rows: [{ next_doc_seq: 42 }] };
    if (text.includes('INSERT INTO public.purchase_approval\n')) {
      return { rows: [{ id: 9, status_code: params[5], approve_code: params[1] }] };
    }
    if (text.includes('INSERT INTO public.purchase_approval_detail')) {
      return { rows: [{ id: nextDetailId++, product_code: params[1], proposed_quantity: params[10] }] };
    }
    return { rows: [], rowCount: 1 };
  };
  return { query, calls };
};

const line = (product_code, qty, amount, extra = {}) => ({
  product_code,
  usage_plan_flag: 'ในแผน',
  budget_year: 2569,
  proposed_quantity: qty,
  proposed_amount: amount,
  ...extra,
});

const plan = (product_code, purchase_qty, purchased_qty, extra = {}) => ({
  product_code,
  budget_year: 2569,
  usage_plan_flag: 'ในแผน',
  purchase_qty,
  purchased_qty,
  ...extra,
});

const baseInput = (details, header = {}) => ({
  header: { created_by: 'system', ...header },
  details,
  docDate: '2026-11-16',
  budgetYear: 2570,
  statuses,
  actor: 'สมชาย',
  user: { role: 'Admin', departmentId: 1 },
  now,
});

const statementKinds = (calls) =>
  calls.map(({ text }) => {
    if (text.includes('FROM public.product p')) return 'products';
    if (text.includes('FROM public.category')) return 'category';
    if (text.includes('pg_advisory_xact_lock')) return 'lock';
    if (text.includes('FROM public.purchase_plan')) return 'quota';
    if (text.includes('MAX(doc_seq)')) return 'seq';
    if (text.includes('INSERT INTO public.purchase_approval_detail')) return 'detail';
    if (text.includes('INSERT INTO public.purchase_approval_inventory_link')) return 'link';
    if (text.includes('INSERT INTO public.purchase_approval')) return 'header';
    if (text.includes('UPDATE public.purchase_approval')) return 'totals';
    return text;
  });

test('remainingQuota mirrors the purchase-plans page arithmetic', () => {
  assert.equal(remainingQuota(100, 30, 20), 50);
  assert.equal(remainingQuota(100, 80, 40), 0);
  assert.equal(remainingQuota(null, undefined, null), 0);
  assert.equal(remainingQuota('100', '30', '20'), 50);
});

test('exceedsQuota rejects only quantities above the remaining quota', () => {
  assert.equal(exceedsQuota(100, 30, 20, 50), false);
  assert.equal(exceedsQuota(100, 30, 20, 51), true);
  assert.equal(exceedsQuota(100, 80, 40, 1), true);
  assert.equal(exceedsQuota(null, null, null, 1), true);
  assert.equal(exceedsQuota(0.3, 0, 0.1, 0.2), false);
  assert.equal(exceedsQuota(0.3, 0, 0.1, 0.21), true);
});

test('createApprovalDocument runs every statement on the given query in order and locks before numbering', async () => {
  const { query, calls } = scriptedQuery([plan('A1', 90, 0), plan('B2', 50, 0)]);

  const created = await createApprovalDocument(
    query,
    baseInput([line('A1', 10, 1000), line('B2', 5, 250.5)])
  );

  assert.deepEqual(statementKinds(calls), [
    'products', 'category', 'lock', 'quota', 'seq', 'header', 'detail', 'link', 'detail', 'link', 'totals',
  ]);
  assert.equal(created.docSeq, 42);
  assert.equal(created.approveCode, 'MED-2570-0042');
  assert.equal(created.header.status, 'DRAFT');
  assert.equal(created.details.length, 2);

  const totals = calls.at(-1);
  assert.match(totals.text, /SET total_items = \(\s*SELECT COUNT\(\*\)/);
  assert.match(totals.text, /SUM\(COALESCE\(pad\.proposed_amount, pad\.approved_amount, 0\)\)/);
  assert.deepEqual(totals.params, [9]);

  const detail = calls.find(({ text }) => text.includes('purchase_approval_detail'));
  assert.equal(detail.params[0], 9);
  assert.equal(detail.params[14], 100);
});

test('createApprovalDocument uses the session actor when the body sends the system placeholder', async () => {
  const { query, calls } = scriptedQuery([plan('A1', 100, 0)]);
  await createApprovalDocument(query, baseInput([line('A1', 1, 10)]));

  const header = calls.find(({ text }) => text.includes('INSERT INTO public.purchase_approval\n'));
  assert.equal(header.params[6], 'สมชาย');
  assert.equal(header.params[10], 'สมชาย');
  assert.equal(header.params[7], null);
  assert.equal(header.params[8], null);
});

test('createApprovalDocument keeps SYSTEM when there is no session and a real body value when given', async () => {
  const anonymous = scriptedQuery([plan('A1', 100, 0)]);
  await createApprovalDocument(anonymous.query, { ...baseInput([line('A1', 1, 10)]), actor: null, header: {} });
  const anonymousHeader = anonymous.calls.find(({ text }) => text.includes('INSERT INTO public.purchase_approval\n'));
  assert.equal(anonymousHeader.params[6], 'SYSTEM');
  assert.equal(anonymousHeader.params[10], 'SYSTEM');

  const named = scriptedQuery([plan('A1', 100, 0)]);
  await createApprovalDocument(named.query, baseInput([line('A1', 1, 10)], { created_by: 'นภา' }));
  const namedHeader = named.calls.find(({ text }) => text.includes('INSERT INTO public.purchase_approval\n'));
  assert.equal(namedHeader.params[10], 'นภา');
});

test('createApprovalDocument rejects a line that exceeds its plan quota before numbering or inserting', async () => {
  const { query, calls } = scriptedQuery([plan('A1', 70, 20)]);

  await assert.rejects(
    () => createApprovalDocument(query, baseInput([line('A1', 51, 510)])),
    (error) => {
      assert.ok(error instanceof PurchaseApprovalError);
      assert.equal(error.status, 409);
      assert.match(error.message, /A1/);
      assert.match(error.message, /เกินโควต้า/);
      return true;
    }
  );
  assert.deepEqual(statementKinds(calls), ['products', 'category', 'lock', 'quota']);
});

test('createApprovalDocument sums repeated lines of one plan row and matches the normalised flag', async () => {
  const plans = [plan('A1', 100, 0), plan('A1', 5, 0, { usage_plan_flag: 'นอกแผน' })];

  const repeated = scriptedQuery(plans);
  await assert.rejects(
    () => createApprovalDocument(repeated.query, baseInput([line('A1', 60, 1), line('A1', 41, 1)])),
    PurchaseApprovalError
  );

  const outOfPlan = scriptedQuery(plans);
  await assert.rejects(
    () => createApprovalDocument(outOfPlan.query, baseInput([line('A1', 6, 1, { usage_plan_flag: 'นอกแผน' })])),
    PurchaseApprovalError
  );

  const withinPlan = scriptedQuery(plans);
  await createApprovalDocument(withinPlan.query, baseInput([line('A1', 6, 1)]));
});

test('createApprovalDocument treats a line without a plan row as having no quota', async () => {
  const { query } = scriptedQuery([]);
  await assert.rejects(() => createApprovalDocument(query, baseInput([line('A1', 1, 1)])), PurchaseApprovalError);
});

test('createApprovalDocument without lines skips product and quota checks but still locks before numbering', async () => {
  const { query, calls } = scriptedQuery([]);
  const created = await createApprovalDocument(query, baseInput([]));

  assert.deepEqual(statementKinds(calls), ['lock', 'seq', 'header', 'totals']);
  assert.equal(created.approveCode, null);
});

test('createApprovalDocument lets a User create only for products their department purchases', async () => {
  const own = scriptedQuery([plan('A1', 100, 0)]);
  await createApprovalDocument(own.query, { ...baseInput([line('A1', 1, 1)]), user: { role: 'User', departmentId: 7 } });

  for (const [details, user] of [
    [[line('A1', 1, 1)], { role: 'User', departmentId: 8 }],
    [[line('A1', 1, 1)], { role: 'User', departmentId: null }],
    [[], { role: 'User', departmentId: 7 }],
  ]) {
    const { query, calls } = scriptedQuery([plan('A1', 100, 0)]);
    await assert.rejects(
      () => createApprovalDocument(query, { ...baseInput(details), user }),
      (error) => error instanceof PurchaseApprovalError && error.status === 403
    );
    assert.ok(!statementKinds(calls).includes('header'));
  }
});

test('createApprovalDocument always creates a DRAFT without an approver', async () => {
  const { query, calls } = scriptedQuery([plan('A1', 100, 0)]);
  const created = await createApprovalDocument(
    query,
    baseInput([line('A1', 1, 1)], { status: 'APPROVED', approved_by: 'ปลอม', approved_at: '2026-01-01' })
  );

  const header = calls.find(({ text }) => text.includes('INSERT INTO public.purchase_approval\n'));
  assert.equal(header.params[5], '001');
  assert.equal(header.params[7], null);
  assert.equal(header.params[8], null);
  assert.equal(created.header.status, 'DRAFT');
});

test('lineQuantity is the larger of proposed and approved quantity', () => {
  assert.equal(lineQuantity({ proposed_quantity: 0, approved_quantity: 5000 }), 5000);
  assert.equal(lineQuantity({ proposed_quantity: 10, approved_quantity: 4 }), 10);
  assert.equal(lineQuantity({ proposed_quantity: '7', approved_quantity: null }), 7);
  assert.equal(lineQuantity({}), 0);
});

test('createApprovalDocument checks quota against an approved quantity above the proposed one', async () => {
  const { query, calls } = scriptedQuery([plan('A1', 100, 0)]);
  await assert.rejects(
    () => createApprovalDocument(query, baseInput([line('A1', 0, 0, { approved_quantity: 5000 })])),
    (error) => error instanceof PurchaseApprovalError && error.status === 409 && /5,000 > 100/.test(error.message)
  );
  assert.deepEqual(statementKinds(calls), ['products', 'category', 'lock', 'quota']);
});

test('reactivatesApproval is true only when a REJECTED or CANCELLED document comes back to life', () => {
  assert.equal(reactivatesApproval(statuses, '004', 'DRAFT'), true);
  assert.equal(reactivatesApproval(statuses, '005', 'PENDING'), true);
  assert.equal(reactivatesApproval(statuses, '005', '003'), true);
  assert.equal(reactivatesApproval(statuses, '004', 'CANCELLED'), false);
  assert.equal(reactivatesApproval(statuses, '001', 'APPROVED'), false);
  assert.equal(reactivatesApproval(statuses, '005', 'ARCHIVED'), false);
});

test('assertApprovalWithinQuota locks, then checks the document lines under their own plan year', async () => {
  const calls = [];
  const query = async (text, params = []) => {
    calls.push({ text, params });
    if (text.includes('FROM public.purchase_approval_detail pad')) {
      return {
        rows: [
          { product_code: 'A1', budget_year: 2569, usage_plan_flag: 'ในแผน', proposed_quantity: '30', approved_quantity: '30' },
          { product_code: 'A1', budget_year: 2569, usage_plan_flag: null, proposed_quantity: '25', approved_quantity: null },
        ],
      };
    }
    if (text.includes('FROM public.purchase_plan')) return { rows: [plan('A1', 100, 50)] };
    return { rows: [] };
  };

  await assert.rejects(() => assertApprovalWithinQuota(query, 9), (error) => error.status === 409 && /55 > 50/.test(error.message));
  assert.match(calls[0].text, /pg_advisory_xact_lock/);
  assert.deepEqual(calls[1].params, [9]);
  assert.match(calls[1].text, /COALESCE\(pad\.budget_year, pa\.budget_year\) AS budget_year/);
});

test('assertApprovalWithinQuota passes a document that fits and skips the plan lookup when it has no lines', async () => {
  const fits = async (text) =>
    text.includes('FROM public.purchase_approval_detail pad')
      ? { rows: [{ product_code: 'A1', budget_year: 2569, usage_plan_flag: 'ในแผน', proposed_quantity: 50, approved_quantity: 0 }] }
      : { rows: text.includes('FROM public.purchase_plan') ? [plan('A1', 100, 50)] : [] };
  await assertApprovalWithinQuota(fits, 9);

  const texts = [];
  await assertApprovalWithinQuota(async (text) => {
    texts.push(text);
    return { rows: [] };
  }, 9);
  assert.equal(texts.some((text) => text.includes('FROM public.purchase_plan')), false);
});

test('toDateOnly keeps a plain date and reads a node-pg timestamp in Bangkok', () => {
  assert.equal(toDateOnly('2026-11-16'), '2026-11-16');
  assert.equal(toDateOnly('2026-11-15T17:00:00.000Z'), '2026-11-16');
  assert.equal(toDateOnly('not a date'), null);
  assert.equal(toDateOnly('2026-02-30'), null);
  assert.equal(toDateOnly('2026-13-01'), null);
});

test('pgConflictMessage maps unique and foreign-key violations to Thai messages', () => {
  assert.match(pgConflictMessage({ code: '23505', detail: 'Key (approve_code)=(MED-2570-0001) already exists.' }), /รหัสอนุมัติ/);
  assert.match(pgConflictMessage({ code: '23505', detail: 'Key (x)=(1) already exists.' }), /ข้อมูลซ้ำ/);
  assert.match(pgConflictMessage({ code: '23503', message: 'update or delete on table "purchase_approval" violates foreign key' }), /อ้างอิงรายการนี้/);
  assert.match(pgConflictMessage({ code: '23503', message: 'insert or update on table "purchase_approval" violates foreign key' }), /ข้อมูลอ้างอิงไม่ถูกต้อง/);
  assert.equal(pgConflictMessage(new Error('boom')), null);
  assert.equal(pgConflictMessage(null), null);
});

test('thaiBahtText reads เอ็ด after the millions and handles satang', () => {
  assert.equal(thaiBahtText(1000001), 'หนึ่งล้านเอ็ดบาทถ้วน');
  assert.equal(thaiBahtText(1000000), 'หนึ่งล้านบาทถ้วน');
  assert.equal(thaiBahtText(21000011), 'ยี่สิบเอ็ดล้านสิบเอ็ดบาทถ้วน');
  assert.equal(thaiBahtText(1), 'หนึ่งบาทถ้วน');
  assert.equal(thaiBahtText(101), 'หนึ่งร้อยเอ็ดบาทถ้วน');
  assert.equal(thaiBahtText('1234.50'), 'หนึ่งพันสองร้อยสามสิบสี่บาทห้าสิบสตางค์');
  assert.equal(thaiBahtText(0.999), 'หนึ่งบาทถ้วน');
  assert.equal(thaiBahtText(0), 'ศูนย์บาทถ้วน');
});

test('approvalStatusFields rejects an unknown status', () => {
  assert.equal(approvalStatusFields(statuses, 'ARCHIVED', { currentCode: '001', actor: 'a', now }), null);
  assert.equal(approvalStatusFields(statuses, '', { currentCode: '001', actor: 'a', now }), null);
});

test('approvalStatusFields stamps approver only when the document becomes APPROVED', () => {
  assert.deepEqual(approvalStatusFields(statuses, 'APPROVED', { currentCode: '002', actor: 'สมชาย', now }), {
    status: '003',
    approved_at: now,
    approved_by: 'สมชาย',
  });
  assert.deepEqual(approvalStatusFields(statuses, '003', { currentCode: '002', actor: null, now }), {
    status: '003',
    approved_at: now,
  });
  assert.deepEqual(approvalStatusFields(statuses, 'APPROVED', { currentCode: '003', actor: 'สมชาย', now }), {
    status: '003',
  });
  assert.deepEqual(approvalStatusFields(statuses, 'REJECTED', { currentCode: '002', actor: 'สมชาย', now }), {
    status: '004',
  });
});

test('approvalStatusFields clears the approver when a document leaves APPROVED', () => {
  assert.deepEqual(approvalStatusFields(statuses, 'REJECTED', { currentCode: '003', actor: 'สมชาย', now }), {
    status: '004',
    approved_by: null,
    approved_at: null,
  });
  assert.deepEqual(
    approvalStatusFields(statuses, 'PENDING', { currentCode: '003', actor: null, now, pendingNote: 'รอ' }),
    { status: '002', approved_by: null, approved_at: null, pending_note: 'รอ' }
  );
});

test('approvalStatusFields writes pending_note only for PENDING', () => {
  assert.deepEqual(
    approvalStatusFields(statuses, 'PENDING', { currentCode: '001', actor: null, now, pendingNote: 'รอเอกสาร' }),
    { status: '002', pending_note: 'รอเอกสาร' }
  );
  assert.deepEqual(
    approvalStatusFields(statuses, 'REJECTED', { currentCode: '001', actor: null, now, pendingNote: 'รอเอกสาร' }),
    { status: '004' }
  );
});
