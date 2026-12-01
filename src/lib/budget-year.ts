export type BudgetYearQuery = (
  text: string,
  params?: unknown[]
) => Promise<{ rows: Array<{ sys_value: string | null }> }>;

const FISCAL_YEAR_START_MONTH = 10;

export function budgetYearOf(date: Date): number {
  const year = date.getFullYear();
  return date.getMonth() + 1 >= FISCAL_YEAR_START_MONTH ? year + 544 : year + 543;
}

export function budgetYearOfDateString(dateValue: string): number {
  const parsedDate = new Date(`${dateValue}T00:00:00`);
  if (Number.isNaN(parsedDate.getTime())) {
    throw new Error(`Invalid date: ${dateValue}`);
  }
  return budgetYearOf(parsedDate);
}

export function currentBudgetYear(now: Date = new Date()): number {
  return budgetYearOf(now);
}

export function budgetYearSql(dateExpression: string): string {
  return `(CASE
    WHEN EXTRACT(MONTH FROM ${dateExpression}) >= ${FISCAL_YEAR_START_MONTH}
      THEN EXTRACT(YEAR FROM ${dateExpression})::int + 544
    ELSE EXTRACT(YEAR FROM ${dateExpression})::int + 543
  END)`;
}

// Only a whole Buddhist Era year counts; a CE year such as 2026 is a typo, not year 2026 BE.
export function parseBudgetYear(value: unknown): number | null {
  const year = Number(value);
  return Number.isInteger(year) && year >= 2500 && year <= 2700 ? year : null;
}

export async function getConfiguredBudgetYear(query: BudgetYearQuery, now: Date = new Date()): Promise<number> {
  const result = await query(
    `SELECT NULLIF(TRIM(sys_value), '') AS sys_value
     FROM public.sys_setting
     WHERE sys_name = 'budget_year'
     LIMIT 1`
  );
  return parseBudgetYear(result.rows[0]?.sys_value) ?? budgetYearOf(now);
}
