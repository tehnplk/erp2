// Lays the purchase-approval memo out on A4 sheets from measured block heights (px).
// Every sheet that holds rows repeats the table head; the total row never sits alone;
// the closing block (หมายเหตุ, จึงเรียนมา, signatures) always stays on one sheet.
export type MemoPage = { head: boolean; rows: number[]; total: boolean; closing: boolean };

export type MemoHeights = {
  page: number; // usable height inside one sheet
  head: number; // memo heading down to the table
  table: number; // table head row plus the table frame, paid on every sheet with a table
  row: number[]; // each item row
  total: number; // the รวม row
  closing: number; // หมายเหตุ through the director's signature
};

export function paginateMemo(h: MemoHeights): MemoPage[] {
  const pages: MemoPage[] = [];
  let page: MemoPage = { head: true, rows: [], total: false, closing: false };
  let used = h.head + h.table;

  const startPage = (rows: number[]) => {
    pages.push(page);
    page = { head: false, rows, total: false, closing: false };
    used = h.table + rows.reduce((sum, index) => sum + h.row[index], 0);
  };

  h.row.forEach((height, index) => {
    if (page.rows.length > 0 && used + height > h.page) startPage([]);
    page.rows.push(index);
    used += height;
  });

  // The total row takes the last item row with it rather than open a sheet alone.
  if (used + h.total > h.page && page.rows.length > 0) startPage([page.rows.pop()!]);
  page.total = true;
  used += h.total;

  if (used + h.closing > h.page) {
    pages.push(page);
    page = { head: false, rows: [], total: false, closing: true };
  } else {
    page.closing = true;
  }
  pages.push(page);
  return pages;
}
