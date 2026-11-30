// Re-imports product (module 1), usage_plan (module 2) and the purchase-plan
// fields (module 3) from the "data" sheet of each Google Sheet.
// purchase_plan is a view over usage_plan + product, so module 3 lands in
// product.purchase_department_id and usage_plan.plan_flag / budget_year.
// --opening-stock instead receives module 3 จำนวน/มูลค่ายกยอดมา (zero rows included) into
// the inventory as one OPENING_BALANCE receipt, after init. Rerunning replaces it.
// Usage: node scripts/import-modules-from-sheet.cjs [--opening-stock] [--write]
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const { Client } = require('pg');

const SHEETS = {
  m1: '10oZTwM-F5CTjlfyBMVzVUgArlkpiIWcXZ4sVDJ5gtvU',
  m2: '1RlZsbgTnpjKTxSeMW6GIJ5AUMxmHacXo4LOEL5aoRGM',
  m3: '1xy8XOZeAgmIOdogJeyCbG5NBS46l0QLnhdsN1pDcix0',
};
const WRITE = process.argv.includes('--write');
const OPENING_STOCK = process.argv.includes('--opening-stock');
const BUDGET_YEAR = 2570;
const OPENING_LOT = `ยกมา-${BUDGET_YEAR}`;
const OPENING_RECEIPT_NO = `RCV-OPENING-${BUDGET_YEAR}`;
const OPENING_DATE = '2026-10-01'; // 1 ต.ค. 2569, first day of fiscal 2570

// Sheet department names that differ from department.name
const DEPT_ALIAS = {
  'งานการพยาบาลผู้ป่วยโรคไม่ติดต่อเรื้อรัง': 'งานโรคไม่ติดต่อเรื้อรัง',
  'กลุ่มงานการพยาบาล': 'กลุ่มการพยาบาล',
  'งานการพยาบาลผู้ป่วยในชาย': 'งานผู้ป่วยในชาย',
  'งานการพยาบาลผู้ป่วยในหญิงและเด็ก': 'งานผู้ป่วยในหญิงและเด็ก',
  'งานการพยาบาลผู้คลอด': 'งานห้องคลอด',
  'งานการพยาบาลผู้ป่วยอุบัติเหตุฉุกเฉินและนิติเวช': 'งานอุบัติเหตุฉุกเฉิน',
  'งานหน่วยป้องกันการติดเชื้อและหน่วยจ่ายกลาง': 'งานจ่ายกลาง',
  'งานการพยาบาลผู้ป่วยผ่าตัด': 'งานห้องผ่าตัด',
  'กลุ่มงานประกันสุขภาพและดิจิตอล': 'กลุ่มงานประกันสุขภาพ',
  'กลุ่มงานเวชกรรมฟื้นฟูและการแพทย์ทางเลือก': 'กลุ่มงานเวชกรรมฟื้นฟู',
  'งานการแพทย์แผนไทย': 'งานแพทย์แผนไทย',
  'กลุ่มงานบริการด้านปฐมภูมิและองค์รวม': 'กลุ่มงานบริการด้านปฐมภูมิฯ',
  'งานการพยาบาลผู้ป่วยนอก': 'งานผู้ป่วยนอก',
  'กลุ่มงานรังสีวิทยา': 'งานรังสีวิทยา',
  'ศูนย์สุขภาพชุมชนร่วมใจ': 'PCU_ร่วมใจ',
  'ศูนย์สุขภาพชุมชนวังทอง': 'PCU_วังทอง',
  'กลุ่มงานจิตเวชและยาเสพติด': 'กลุ่มงานสุขภาพจิต',
  'งานศูนย์คุณภาพ': 'ศูนย์คุณภาพ',
};

function loadEnvFile() {
  const envPath = path.join(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    const eq = trimmed.indexOf('=');
    if (!trimmed || trimmed.startsWith('#') || eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!process.env[key]) process.env[key] = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
  }
}

// Sheet rows that reuse another product's code: "code|name" -> real code (product.code is unique)
const CODE_FIX = {
  'P210-001119|จ้างเหมาบำรุงรักษาเครื่องแปลงภาพเอ็กซเรีย์ดิจิตอลในช่องปาก': 'P210-001120',
};
function fixCode(code, name) {
  return CODE_FIX[`${code}|${name}`] || code;
}

async function readDataSheet(id) {
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`);
  if (!res.ok) throw new Error(`Sheet ${id}: HTTP ${res.status}`);
  const wb = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: 'buffer' });
  const ws = wb.Sheets.data;
  if (!ws) throw new Error(`Sheet ${id}: no "data" tab`);
  return XLSX.utils
    .sheet_to_json(ws, { defval: '' })
    .map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k.trim(), typeof v === 'string' ? v.trim() : v])));
}

const text = (v) => (v === '' || v == null ? null : String(v).trim() || null);
const num = (v) => {
  if (v === '' || v == null) return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
  if (!Number.isFinite(n)) throw new Error(`Not a number: ${v}`);
  return n;
};
const int = (v) => {
  const n = num(v);
  return n == null ? null : Math.round(n);
};
const bool = (v) => !(v === false || /^(false|0|no)$/i.test(String(v).trim()));

async function importOpeningStock() {
  const m3 = await readDataSheet(SHEETS.m3);
  const lines = m3
    .map((r) => ({
      code: fixCode(text(r['รหัสสินค้า']), text(r['ชื่อสินค้า'])),
      qty: num(r['จำนวนยกยอดมา']) ?? 0,
      value: num(r['มูลค่ายกยอดมา']) ?? 0,
    }))
    // zero rows are received too, so the stock page lists them as remaining 0
    .filter((l) => l.code);
  const sum = (key) => lines.reduce((s, l) => s + l[key], 0);
  console.log(`opening lines=${lines.length} (zero=${lines.filter((l) => l.qty === 0).length}) qty=${sum('qty')} value=${sum('value').toFixed(2)} lot=${OPENING_LOT} date=${OPENING_DATE}`);
  if (lines.some((l) => l.qty < 0 || l.value < 0)) throw new Error('negative จำนวน/มูลค่ายกยอดมา');
  if (new Set(lines.map((l) => l.code)).size !== lines.length) throw new Error('duplicate product code in module 3');

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query('SELECT id, code FROM public.product WHERE is_active AND code = ANY($1::text[])', [
      lines.map((l) => l.code),
    ]);
    const productId = new Map(rows.map((r) => [r.code, r.id]));
    const missing = lines.filter((l) => !productId.has(l.code)).map((l) => l.code);
    if (missing.length) throw new Error(`products not found: ${missing.join(', ')}`);

    if (!WRITE) {
      console.log('dry run — pass --write to receive the opening stock');
      return;
    }

    await client.query('BEGIN');
    // A rerun replaces the previous opening receipt and its lots. Once a lot has been issued
    // from, inventory_issue_item's RESTRICT FK makes this fail and the transaction rolls back.
    await client.query('DELETE FROM public.inventory_stock_lot WHERE lot_no = $1', [OPENING_LOT]);
    await client.query('DELETE FROM public.inventory_receipt WHERE receipt_no = $1', [OPENING_RECEIPT_NO]);
    const { rows: [receipt] } = await client.query(
      `INSERT INTO public.inventory_receipt (receipt_no, receipt_type, receipt_date, note)
       VALUES ($1, 'OPENING_BALANCE', $2, $3) RETURNING id`,
      [OPENING_RECEIPT_NO, OPENING_DATE, `ยอดยกมา ปีงบ ${BUDGET_YEAR} จากโมดูล 3`],
    );
    for (const l of lines) {
      const id = productId.get(l.code);
      await client.query(
        `INSERT INTO public.inventory_receipt_item (receipt_id, product_id, lot_no, received_qty, total_price, unit_price)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [receipt.id, id, OPENING_LOT, l.qty, l.value, l.qty === 0 ? 0 : Number((l.value / l.qty).toFixed(4))],
      );
      await client.query(
        `INSERT INTO public.inventory_stock_lot (product_id, lot_no, qty_on_hand, total_value) VALUES ($1, $2, $3, $4)`,
        [id, OPENING_LOT, l.qty, l.value],
      );
    }
    await client.query('COMMIT');

    const { rows: [check] } = await client.query(
      `SELECT count(*)::int AS products, sum(total_qty)::text AS qty, sum(total_value)::text AS value FROM public.inventory_stock_summary`,
    );
    console.log(JSON.stringify(check));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

async function main() {
  loadEnvFile();
  if (OPENING_STOCK) return importOpeningStock();
  const [m1, m2, m3] = await Promise.all([readDataSheet(SHEETS.m1), readDataSheet(SHEETS.m2), readDataSheet(SHEETS.m3)]);
  console.log(`rows: m1=${m1.length} m2=${m2.length} m3=${m3.length}`);

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const { rows: depts } = await client.query('SELECT id, department_code, name FROM department');
    const deptByName = new Map(depts.map((d) => [d.name.trim(), d]));
    const missingDepts = new Map();
    const dept = (name, where) => {
      const key = text(name);
      if (!key) return null;
      const found = deptByName.get(DEPT_ALIAS[key] || key);
      if (!found) missingDepts.set(`${where}: ${key}`, (missingDepts.get(`${where}: ${key}`) || 0) + 1);
      return found || null;
    };

    // module 3: per product code -> purchase dept, plan flag, budget year
    const planByCode = new Map();
    for (const r of m3) {
      const code = fixCode(text(r['รหัสสินค้า']), text(r['ชื่อสินค้า']));
      if (!code) continue;
      if (planByCode.has(code)) console.warn(`m3 duplicate code ${code}`);
      planByCode.set(code, {
        dept: dept(r['หน่วยงานที่มีหน้าที่จัดซื้อ'], 'm3'),
        flag: text(r['รายการในแผน/นอกแผน']) === 'นอกแผน' ? 'นอกแผน' : 'ในแผน',
        year: int(r['ปีงบประมาณ']),
        purchase_qty: num(r['จำนวนที่ต้องซื้อเพิ่มในปี']) ?? 0,
      });
    }
    const otherYears = [...planByCode.values()].filter((p) => p.year !== BUDGET_YEAR);
    if (otherYears.length) console.warn(`m3 rows not in ${BUDGET_YEAR}: ${otherYears.length} (imported as ${BUDGET_YEAR})`);

    const products = m1
      .filter((r) => text(r['รหัสสินค้า']))
      .map((r) => ({
        code: fixCode(text(r['รหัสสินค้า']), text(r['ชื่อสินค้า'])),
        category: text(r['หมวดสินค้า']) || '',
        name: text(r['ชื่อสินค้า']) || '',
        type: text(r['ประเภทสินค้า']) || '',
        subtype: text(r['ประเภทสินค้าย่อย']) || '',
        unit: text(r['หน่วยนับ']) || '',
        cost_price: num(r['ราคาทุนต่อหน่วย']),
        sell_price: num(r['ราคาขายต่อหน่วย']),
        // init starts the fiscal year with no stock: sheet ยอดยกมา/มูลค่ายกมา are ignored
        stock_balance: 0,
        stock_value: 0,
        seller_code: text(r['รหัสร้านค้า']),
        image: text(r['รูปสินค้า']),
        flag_activate: bool(r['flag_activate']),
        admin_note: text(r['admin_note']),
      }))
      .map((p) => ({ ...p, purchase_department_id: planByCode.get(p.code)?.dept?.id ?? null }));
    const productCodes = new Set(products.map((p) => p.code));
    if (productCodes.size !== products.length) console.warn(`m1 duplicate codes: ${products.length - productCodes.size}`);

    // purchase_plan sums usage_plan.purchase_qty per product, so the module 3 quantity goes on one row only
    const purchaseQtyPlaced = new Set();
    const usagePlans = m2
      .filter((r) => text(r['code']))
      .map((r) => {
        const code = fixCode(text(r['code']), text(r['ชื่อสินค้า']));
        const plan = planByCode.get(code);
        const firstForCode = !purchaseQtyPlaced.has(code);
        purchaseQtyPlaced.add(code);
        return {
          product_code: code,
          requested_amount: num(r['จำนวนที่ต้องการใช้']),
          approved_quota: num(r['จำนวนที่อนุมัติให้ใช้ได้ในปีงบนั้นๆ (โควต้า)']),
          purchase_qty: firstForCode ? plan?.purchase_qty ?? null : null,
          budget_year: BUDGET_YEAR,
          requesting_dept_code: dept(r['คนที่ต้องการใช้(แผนก)'], 'm2')?.department_code ?? null,
          plan_flag: plan?.flag ?? 'ในแผน',
        };
      });
    console.log(`products=${products.length} usage_plans=${usagePlans.length}`);
    console.log(`m3 codes without a usage plan (purchase_qty dropped): ${[...planByCode.keys()].filter((c) => !purchaseQtyPlaced.has(c)).length}`);
    console.log(`m2 codes not in m1: ${usagePlans.filter((u) => !productCodes.has(u.product_code)).length}`);
    console.log(`m1 codes not in m3: ${products.filter((p) => !planByCode.has(p.code)).length}`);
    console.log(`products without purchase dept: ${products.filter((p) => p.purchase_department_id == null).length}`);
    console.log(`usage plans without dept: ${usagePlans.filter((u) => !u.requesting_dept_code).length}`);
    console.log(`plan_flag นอกแผน: ${usagePlans.filter((u) => u.plan_flag === 'นอกแผน').length}`);
    if (missingDepts.size) console.log('unmatched department names:', Object.fromEntries(missingDepts));

    if (!WRITE) {
      console.log('dry run — pass --write to replace data');
      return;
    }

    await client.query('BEGIN');
    // init starts with no stock: inventory rows reference product with ON DELETE RESTRICT, so they go first
    await client.query('DELETE FROM public.inventory_issue');
    await client.query('DELETE FROM public.inventory_stock_lot');
    await client.query('DELETE FROM public.inventory_receipt');
    await client.query('DELETE FROM public.usage_plan');
    await client.query('DELETE FROM public.product');
    await client.query('ALTER SEQUENCE public."Survey_id_seq" RESTART');
    await client.query('ALTER SEQUENCE public."Product_id_seq" RESTART');
    for (const p of products) {
      await client.query(
        `INSERT INTO public.product (code, category, name, type, subtype, unit, cost_price, sell_price, stock_balance,
           stock_value, seller_code, image, flag_activate, admin_note, purchase_department_id, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,true)`,
        [p.code, p.category, p.name, p.type, p.subtype, p.unit, p.cost_price, p.sell_price, p.stock_balance,
          p.stock_value, p.seller_code, p.image, p.flag_activate, p.admin_note, p.purchase_department_id],
      );
    }
    for (const u of usagePlans) {
      await client.query(
        `INSERT INTO public.usage_plan (product_code, requested_amount, approved_quota, purchase_qty, budget_year,
           sequence_no, requesting_dept_code, plan_flag)
         VALUES ($1,$2,$3,$4,$5,1,$6,$7)`,
        [u.product_code, u.requested_amount, u.approved_quota, u.purchase_qty, u.budget_year, u.requesting_dept_code,
          u.plan_flag],
      );
    }
    await client.query('COMMIT');

    const { rows } = await client.query(
      `SELECT (SELECT count(*) FROM product)::int AS product, (SELECT count(*) FROM usage_plan)::int AS usage_plan,
              (SELECT count(*) FROM purchase_plan)::int AS purchase_plan,
              (SELECT sum(u.requested_amount * p.cost_price) FROM usage_plan u JOIN product p ON p.code = u.product_code)::text AS usage_value,
              (SELECT round(sum(purchase_value)::numeric, 2) FROM purchase_plan)::text AS purchase_value`,
    );
    console.log(JSON.stringify(rows[0]));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
