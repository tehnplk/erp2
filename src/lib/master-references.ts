import { apiConflict } from '@/lib/api-response';
import { pgQuery } from '@/lib/pg';

export type MasterReference = { label: string; table: string; column: string; value: unknown };

export const isForeignKeyViolation = (error: unknown) => (error as { code?: string } | null)?.code === '23503';

export const referencedConflictMessage = (action: string) =>
  `ไม่สามารถ${action}ได้ เนื่องจากข้อมูลนี้ถูกใช้งานอยู่`;

// Table and column names come from route constants, never from the request.
export async function referenceConflict(action: string, references: MasterReference[]) {
  const results = await Promise.all(
    references.map(({ table, column, value }) =>
      pgQuery(`SELECT 1 FROM public.${table} WHERE ${column} = $1 LIMIT 1`, [value])
    )
  );
  const labels = references.filter((_, index) => results[index].rows.length > 0).map(({ label }) => label);
  return labels.length > 0
    ? apiConflict(`ไม่สามารถ${action}ได้ เนื่องจากมีการใช้งานอยู่ใน ${labels.join(', ')}`)
    : null;
}
