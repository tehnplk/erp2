import test from 'node:test';
import assert from 'node:assert/strict';

import { paginateMemo } from '../src/lib/memo-pagination.ts';

const heights = (rowCount, extra = {}) => ({
  page: 1000,
  head: 300,
  table: 50,
  row: Array(rowCount).fill(40),
  total: 40,
  closing: 400,
  ...extra,
});

test('a short memo fits one sheet with everything on it', () => {
  assert.deepEqual(paginateMemo(heights(3)), [{ head: true, rows: [0, 1, 2], total: true, closing: true }]);
});

test('rows that overflow continue on the next sheet and the closing block moves whole', () => {
  // Sheet 1: 300 + 50 + 16 rows x 40 = 990. Sheet 2: 50 + 4 rows + total = 250, closing 400 fits.
  const pages = paginateMemo(heights(20));
  assert.equal(pages.length, 2);
  assert.deepEqual(pages[0], { head: true, rows: [...Array(16).keys()], total: false, closing: false });
  assert.deepEqual(pages[1], { head: false, rows: [16, 17, 18, 19], total: true, closing: true });
});

test('a closing block that does not fit goes to its own sheet', () => {
  // 300 + 50 + 10 x 40 + 40 = 790; closing 400 would reach 1190.
  const pages = paginateMemo(heights(10));
  assert.deepEqual(pages.map((page) => [page.rows.length, page.total, page.closing]), [[10, true, false], [0, false, true]]);
});

test('the total row takes the last item row with it instead of sitting alone', () => {
  // 300 + 50 + 16 x 40 = 990: the 16th row fits but the total would not.
  const pages = paginateMemo(heights(16));
  assert.deepEqual(pages[0].rows, [...Array(15).keys()]);
  assert.deepEqual(pages[1], { head: false, rows: [15], total: true, closing: true });
});

test('a memo without items still gets its total and closing', () => {
  assert.deepEqual(paginateMemo(heights(0)), [{ head: true, rows: [], total: true, closing: true }]);
});
