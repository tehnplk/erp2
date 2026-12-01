import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { pgPool, pgQuery } from '@/lib/pg';
import { invalidateCaches } from '@/lib/redis';
import { apiError, apiForbidden } from '@/lib/api-response';
import { canActOnAnyDepartment } from '@/lib/access-control';
import { validateRequest } from '@/lib/validation/validate';
import { updatePurchaseApprovalSchema, idParamSchema } from '@/lib/validation/schemas';
import { get_approval_doc_status_items, get_approval_doc_status_value } from '@/lib/approval-doc-status';
import { budgetYearOfDateString } from '@/lib/budget-year';
import {
  APPROVAL_STATUS,
  PurchaseApprovalError,
  approvalStatusFields,
  assertApprovalWithinQuota,
  findApprovalDocStatus,
  pgConflictMessage,
  reactivatesApproval,
  sessionActor,
  toDateOnly,
  type ApprovalStatusFields,
  type PurchaseApprovalQuery,
} from '@/lib/purchase-approval';

const REVIEW_STATUSES = new Set<string>([APPROVAL_STATUS.APPROVED, APPROVAL_STATUS.REJECTED]);

// Admin and Manager act on any approval. Anyone else edits only approvals whose every line is
// purchased by their own department, and never approves or rejects.
const forbidEdit = async (
  user: { role?: string | null; departmentId?: number | null } | undefined,
  approvalId: number,
  targetStatus: string | null | undefined
) => {
  if (canActOnAnyDepartment(user?.role)) return null;
  if (targetStatus && REVIEW_STATUSES.has(targetStatus)) {
    return apiForbidden('เฉพาะผู้ดูแลระบบหรือผู้จัดการเท่านั้นที่อนุมัติหรือไม่อนุมัติเอกสารได้');
  }
  const lines = await pgQuery<{ total: number; own: number }>(
    `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE purchase_department_id = $2)::int AS own
     FROM public.purchase_approval_detail
     WHERE purchase_approval_id = $1`,
    [approvalId, user?.departmentId ?? null]
  );
  const { total = 0, own = 0 } = lines.rows[0] ?? {};
  return total > 0 && own === total ? null : apiForbidden('ไม่มีสิทธิ์แก้ไขเอกสารอนุมัติของหน่วยงานอื่น');
};

const inTransaction = async <T>(work: (query: PurchaseApprovalQuery) => Promise<T>) => {
  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client.query.bind(client));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

const knownErrorResponse = (error: unknown) => {
  if (error instanceof PurchaseApprovalError) {
    return apiError(error.message, error.status);
  }
  const conflict = pgConflictMessage(error);
  return conflict ? apiError(conflict, 409) : null;
};

const RETURNING_COLUMNS = `id, doc_seq, approve_code, doc_no, doc_date, budget_year, seller_id, COALESCE(is_inspection, false) AS is_inspection, status AS status_code, total_amount, total_items, prepared_by, approved_by, approved_at, notes, pending_note, created_at, updated_at, version`;

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const parsedId = idParamSchema.safeParse({ id });
    if (!parsedId.success) {
      return NextResponse.json({ error: 'Invalid ID format' }, { status: 400 });
    }

    const numericId = parsedId.data.id;
    const body = await request.json();

    const { status, pending_note, is_inspection } = body;

    const hasStatusUpdate = status !== undefined;
    const hasInspectionUpdate = is_inspection !== undefined;

    if (!hasStatusUpdate && !hasInspectionUpdate) {
      return NextResponse.json({ error: 'No supported fields to update' }, { status: 400 });
    }

    const statuses = hasStatusUpdate ? await get_approval_doc_status_items() : [];
    const target = hasStatusUpdate ? findApprovalDocStatus(statuses, status) : null;
    if (hasStatusUpdate && !target) {
      return NextResponse.json({ error: 'Invalid status. Must be DRAFT, PENDING, APPROVED, REJECTED, or CANCELLED' }, { status: 400 });
    }

    const existingResult = await pgQuery('SELECT id, status FROM public.purchase_approval WHERE id = $1 LIMIT 1', [numericId]);
    if (existingResult.rows.length === 0) {
      return NextResponse.json({ error: 'Purchase approval not found' }, { status: 404 });
    }
    const currentCode: string | null = existingResult.rows[0].status;

    const session = await auth();
    const forbidden = await forbidEdit(session?.user, numericId, target?.status);
    if (forbidden) return forbidden;

    const fields: Partial<ApprovalStatusFields> & { is_inspection?: boolean } = {};
    if (hasStatusUpdate) {
      Object.assign(
        fields,
        approvalStatusFields(statuses, status, {
          currentCode,
          actor: sessionActor(session?.user),
          now: new Date(),
          pendingNote: pending_note,
        })
      );
    }

    if (hasInspectionUpdate) {
      fields.is_inspection = Boolean(is_inspection);
    }

    const queryParams = Object.values(fields);
    const updateFields = [
      'updated_at = CURRENT_TIMESTAMP',
      ...Object.keys(fields).map((column, index) => `${column} = $${index + 1}`),
    ];

    const updated = await inTransaction(async (query) => {
      if (hasStatusUpdate && reactivatesApproval(statuses, currentCode, status)) {
        await assertApprovalWithinQuota(query, numericId);
      }
      return query(
        `UPDATE public.purchase_approval
         SET ${updateFields.join(', ')}
         WHERE id = $${queryParams.length + 1}
         RETURNING ${RETURNING_COLUMNS}`,
        [...queryParams, numericId]
      );
    });

    await invalidateCaches();
    updated.rows[0].status = await get_approval_doc_status_value(updated.rows[0].status_code);
    return NextResponse.json(updated.rows[0]);
  } catch (error) {
    const known = knownErrorResponse(error);
    if (known) return known;
    console.error('Error updating purchase approval status:', error);
    return NextResponse.json({ error: 'Failed to update purchase approval status' }, { status: 500 });
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const parsedId = idParamSchema.safeParse({ id });
    if (!parsedId.success) {
      return NextResponse.json({ error: 'Invalid ID format' }, { status: 400 });
    }

    const numericId = parsedId.data.id;
    const body = await request.json();
    const validation = await validateRequest(updatePurchaseApprovalSchema, body);
    if (!validation.success) {
      return validation.error;
    }

    const docDate = validation.data.doc_date ? toDateOnly(validation.data.doc_date) : undefined;
    if (docDate === null) {
      return NextResponse.json({ error: 'วันที่เอกสารไม่ถูกต้อง' }, { status: 400 });
    }

    const existingResult = await pgQuery('SELECT id, status FROM public.purchase_approval WHERE id = $1 LIMIT 1', [numericId]);
    if (existingResult.rows.length === 0) {
      return NextResponse.json({ error: 'Purchase approval not found' }, { status: 404 });
    }
    const currentCode: string | null = existingResult.rows[0].status;

    const session = await auth();
    const statuses = validation.data.status ? await get_approval_doc_status_items() : [];
    const statusFields: Partial<ApprovalStatusFields> | null = validation.data.status
      ? approvalStatusFields(statuses, validation.data.status, {
          currentCode,
          actor: sessionActor(session?.user),
          now: new Date(),
        })
      : {};
    if (!statusFields) {
      return NextResponse.json({ error: 'Invalid status. Must exist in approval_doc_status master data' }, { status: 400 });
    }

    const forbidden = await forbidEdit(
      session?.user,
      numericId,
      findApprovalDocStatus(statuses, validation.data.status)?.status
    );
    if (forbidden) return forbidden;

    const data: Record<string, unknown> = {
      approve_code: validation.data.approve_code,
      doc_no: validation.data.doc_no,
      doc_date: docDate,
      budget_year: docDate ? budgetYearOfDateString(docDate) : undefined,
      seller_id: validation.data.seller_id,
      is_inspection: validation.data.is_inspection,
      total_amount: validation.data.total_amount,
      total_items: validation.data.total_items,
      prepared_by: validation.data.prepared_by,
      notes: validation.data.notes,
      pending_note: validation.data.pending_note,
      updated_by: validation.data.updated_by ?? 'SYSTEM',
      ...statusFields,
    };

    const assignments: string[] = [];
    const values: unknown[] = [];
    Object.entries(data).forEach(([column, value]) => {
      if (value === undefined) return;
      values.push(value);
      assignments.push(`${column} = $${values.length}`);
    });

    assignments.push('updated_at = CURRENT_TIMESTAMP');
    values.push(numericId);
    const updated = await inTransaction(async (query) => {
      if (statusFields.status && reactivatesApproval(statuses, currentCode, validation.data.status)) {
        await assertApprovalWithinQuota(query, numericId);
      }
      if (data.budget_year !== undefined) {
        // Lines without their own plan year fall back to the document's; pin it before the document year moves.
        await query(
          `UPDATE public.purchase_approval_detail pad
           SET budget_year = pa.budget_year
           FROM public.purchase_approval pa
           WHERE pa.id = pad.purchase_approval_id
             AND pad.purchase_approval_id = $1
             AND pad.budget_year IS NULL`,
          [numericId]
        );
      }
      return query(
        `UPDATE public.purchase_approval SET ${assignments.join(', ')} WHERE id = $${values.length}
         RETURNING ${RETURNING_COLUMNS}`,
        values
      );
    });
    await invalidateCaches();
    updated.rows[0].status = await get_approval_doc_status_value(updated.rows[0].status_code);
    return NextResponse.json(updated.rows[0]);
  } catch (error) {
    const known = knownErrorResponse(error);
    if (known) return known;
    console.error('Error updating purchase approval:', error);
    return NextResponse.json({ error: 'Failed to update purchase approval' }, { status: 500 });
  }
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const parsedId = idParamSchema.safeParse({ id });
    if (!parsedId.success) {
      return NextResponse.json({ error: 'Invalid ID format' }, { status: 400 });
    }

    const numericId = parsedId.data.id;

    await pgQuery('DELETE FROM public.purchase_approval WHERE id = $1', [numericId]);
    await invalidateCaches();
    return NextResponse.json({ success: true });
  } catch (error) {
    const known = knownErrorResponse(error);
    if (known) return known;
    console.error('Error deleting purchase approval:', error);
    return NextResponse.json({ error: 'Failed to delete purchase approval' }, { status: 500 });
  }
}
