// Bản 7.5: hai API của Dsmart POS không được chậm dần theo số đơn, và số câu lệnh không tăng theo số mặt hàng.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, adminLogin, barcodeOf } from './helpers.js';
import { dayRange, localDate } from '../server/util.js';
import { txView, txViews } from '../server/services/core.js';
import { runRetention } from '../server/services/retention.js';

async function setup() {
  const app = await makeApp({ basket: true }); const { db } = app.ctx;
  const admin = (await adminLogin(app)).body.token;
  const key = (await call(app, 'POST', '/api/a/pos/keys', { token: admin, body: { name: 'POS' } })).body.key;
  const order = async (n, skus) => {
    const device = `dev-perf75-${n}-1234567890`, sid = (await call(app, 'POST', '/api/c/sessions', { device, body: { storeId: 'Q7' } })).body.session.id;
    await call(app, 'POST', `/api/c/sessions/${sid}/ops`, { device, body: { ops: skus.map((s, i) => ({ id: 'o' + i, type: 'scan', barcode: barcodeOf(app, 'Q7', s) })) } });
    return (await call(app, 'POST', `/api/c/sessions/${sid}/basket`, { device, body: { ref: `Q7-PERF${n}` } })).body.session.transaction;
  };
  const get = (n) => call(app, 'GET', `/api/pos/v1/baskets/Q7-PERF${n}?pointCode=SP-Q7`, { token: key });
  const paid = (n, t) => call(app, 'POST', `/api/pos/v1/baskets/Q7-PERF${n}/paid`, { token: key, body: { pointCode: 'SP-Q7', posOrderRef: 'HD' + n, amount: t.total, method: 'cash', lines: t.lines } });
  return { app, db, admin, order, get, paid };
}
/** Ghi lại các câu lệnh chạy trong lúc fn. */
async function statements(db, fn) {
  const real = db.prepare; const log = [];
  db.prepare = (sql) => { const st = real.call(db, sql); const w = { ...st }; for (const m of ['get', 'all', 'run']) w[m] = (...a) => { log.push([sql, a]); return st[m](...a); }; return w; };
  try { await fn(); } finally { db.prepare = real; }
  return log;
}

test('lấy giỏ và báo thanh toán: ít câu lệnh, không đọc cả bảng, không tăng theo số mặt hàng', async () => {
  const { app, db, order, get, paid } = await setup();
  const skus = db.prepare("SELECT sku FROM pos_products WHERE store_id = 'Q7' AND stock > 0 LIMIT 8").all().map((r) => r.sku);
  const few = await order('A2345', skus.slice(0, 1)), many = await order('B2345', skus);
  const items = (r) => r.body.items.map((i) => ({ sku: i.sku, barcode: i.barcode, qty: i.qty }));
  let r1, r2; const g1 = await statements(db, async () => { r1 = await get('A2345'); }), g2 = await statements(db, async () => { r2 = await get('B2345'); });
  assert.equal(r1.status, 200); assert.ok(r2.body.items.length > r1.body.items.length);
  assert.ok(g2.length <= g1.length && g1.length <= 5, `lấy giỏ: ${g1.length}, ${g2.length} câu lệnh`);
  const p1 = await statements(db, async () => assert.equal((await paid('A2345', { ...few, lines: items(r1) })).status, 200));
  const p2 = await statements(db, async () => assert.equal((await paid('B2345', { ...many, lines: items(r2) })).status, 200));
  assert.ok(p2.length <= p1.length && p1.length <= 18, `báo thanh toán: ${p1.length}, ${p2.length} câu lệnh`);
  if (db.kind !== 'mssql') for (const [sql, a] of [...g1, ...p1]) {
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...a).map((x) => x.detail).join(' | ');
    assert.ok(!/SCAN (transactions|payments|scan_sessions|audit_events|pos_rejects|cart_items)\b(?! USING INDEX)/.test(plan), `${sql}\n${plan}`);
  }
  await app.close();
});

test('danh sách đơn đọc gộp cho kết quả giống đọc từng đơn', async () => {
  const { app, db, admin, order, get, paid } = await setup();
  const a = await order('C2345', ['SUA01']), g = await get('C2345'); await paid('C2345', { ...a, lines: g.body.items.map((i) => ({ sku: i.sku, qty: i.qty })) }); await order('D2345', ['MI01']);
  const id = db.prepare("SELECT id FROM transactions WHERE cart_code = 'Q7-PERFC2345'").get().id;
  db.prepare("INSERT INTO invoices(transaction_id,type,status,number,created_at) VALUES(?,'retail','issued','A1','2026-01-01T00:00:00.000Z')").run(id);
  db.prepare("INSERT INTO invoices(transaction_id,type,status,number,created_at) VALUES(?,'retail','issued','A2','2026-01-02T00:00:00.000Z')").run(id);
  const rows = db.prepare('SELECT * FROM transactions').all();
  const fixed = (l) => l.map(({ editHoldSeconds, receipt, ...x }) => x);
  assert.deepEqual(fixed(txViews(app.ctx, rows)), fixed(rows.map((t) => txView(app.ctx, t)))); assert.equal(txViews(app.ctx, rows).find((x) => x.id === id).invoice.number, 'A2');
  assert.deepEqual(txViews(app.ctx, []), []);
  const log = await statements(db, () => call(app, 'GET', '/api/a/transactions?storeId=Q7', { token: admin })); assert.ok(log.length < 15, String(log.length));
  await app.close();
});

test('khoảng ngày Việt Nam khớp với cách đổi ngày cũ ở sát nửa đêm', () => {
  const [a, b] = dayRange('2026-12-30');
  assert.equal(a, '2026-12-29T17:00:00.000Z'); assert.equal(b, '2026-12-30T17:00:00.000Z');
  for (const t of ['2026-12-29T16:59:59.999Z', a, '2026-12-30T16:59:59.999Z', b]) assert.equal(t >= a && t < b, localDate(t) === '2026-12-30', t);
  assert.deepEqual(dayRange('2026-12-01', '2026-12-31'), ['2026-11-30T17:00:00.000Z', '2026-12-31T17:00:00.000Z']);
  for (const d of ['sai', '', '2026', '2026-12', '2026-02-31', '+275760-09-13']) assert.deepEqual(dayRange(d), ['', ''], d);
});

test('báo cáo đánh giá từ chối ngày không có thật', async () => {
  const { app, admin } = await setup(); const get = (q) => call(app, 'GET', `/api/a/feedback?storeId=all&${q}`, { token: admin });
  assert.equal((await get('from=2026-02-30&to=2026-03-02')).status, 400);
  assert.equal((await get('from=2026-02-01&to=2026-02-31')).status, 400);
  assert.equal((await get('from=2026-02-01&to=2026-02-28')).status, 200);
  await app.close();
});

test('dọn dữ liệu cũ: số câu lệnh không tăng theo số phiên', async () => {
  const { app, db } = await setup(); const old = '2020-01-01T00:00:00.000Z';
  for (let i = 0; i < 40; i++) {
    db.prepare("INSERT INTO scan_sessions(id,store_id,device_id,status,started_at,last_activity) VALUES(?,'Q7','d','paid',?,?)").run('old' + i, old, old);
    db.prepare("INSERT INTO cart_items(session_id,sku,barcode,name,unit_price,qty,added_at) VALUES(?,'1','1','x',1,1,?)").run('old' + i, old);
  }
  let done; const log = await statements(db, async () => { done = runRetention(app.ctx).done; });
  assert.equal(done.sessions, 40); assert.ok(log.length < 20, String(log.length));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM cart_items WHERE session_id LIKE 'old%'").get().n, 0);
  assert.equal(runRetention(app.ctx).done.sessions, 0);
  await app.close();
});
