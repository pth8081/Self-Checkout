import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, adminLogin } from './helpers.js';
import { localDate } from '../server/util.js';

const PATHS = ['today', 'transactions', 'pos/orders', 'plans', 'random-check', 'reconcile', 'unknown-barcodes'];
const get = (app, token, path, storeId, extra = '') => call(app, 'GET', `/api/a/${path}?storeId=${storeId}${extra}`, { token });

async function setup() {
  const app = await makeApp({ demo: true, basket: true });
  const db = app.ctx.db;
  const token = (await adminLogin(app)).body.token;
  const ids = db.prepare('SELECT id FROM stores WHERE enabled = 1 ORDER BY id').all().map((x) => x.id);
  const now = new Date().toISOString();
  ids.forEach((id, i) => {
    db.prepare("INSERT INTO unknown_barcodes(store_id,barcode,count,last_seen,status) VALUES(?,?,?,?,'new')").run(id, '8930000000017', i + 1, now);
    db.prepare("SELECT id FROM transactions WHERE store_id = ? AND status = 'paid' ORDER BY created_at DESC LIMIT 6").all(id).forEach((t, k) => {
      db.prepare('UPDATE transactions SET created_at = ?, paid_at = ? WHERE id = ?').run(now, now, t.id);
      db.prepare('UPDATE payments SET collected_at = ? WHERE transaction_id = ?').run(now, t.id);
      if (k < 2) db.prepare("UPDATE transactions SET pos_order_ref = ?, pos_status = 'paid', pos_amount = total - ? WHERE id = ?").run(`DS-${id}-${k}`, k * 1000, t.id);
    });
  });
  return { app, db, token, ids };
}

test('Toàn chuỗi: số liệu bằng tổng các chi nhánh', async () => {
  const { app, token, ids } = await setup();
  const one = async (path, extra) => Promise.all(ids.map(async (id) => (await get(app, token, path, id, extra)).body));
  const all = async (path, extra) => { const r = await get(app, token, path, 'all', extra); assert.equal(r.status, 200, path); return r.body; };
  const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);

  const t = await all('today'), ts = await one('today');
  for (const k of ['transactions', 'revenue', 'cash', 'transfer']) assert.equal(t.tiles[k], sum(ts, (x) => x.tiles[k]), k);
  assert.ok(t.tiles.transactions > 0 && t.byStore.length === ids.length);
  for (const b of t.byStore) { const s = ts[ids.indexOf(b.storeId)]; assert.deepEqual([b.transactions, b.revenue, b.inStore, b.waiting], [s.tiles.transactions, s.tiles.revenue, s.inStore, s.waiting]); }
  assert.equal(ts[0].byStore, undefined);

  const o = await all('pos/orders'), os = await one('pos/orders');
  assert.equal(o.orders.length, sum(os, (x) => x.orders.length)); assert.ok(o.orders.every((x) => x.storeName && ids.includes(x.storeId)));
  const diff = await all('pos/orders', '&differs=1'); assert.equal(diff.orders.length, ids.length); assert.ok(diff.orders.every((x) => x.differs));

  const u = await all('unknown-barcodes'); assert.deepEqual([...new Set(u.items.map((x) => x.storeId))].sort(), [...ids].sort());

  const rc = await all('random-check'), rs = await one('random-check');
  for (const id of ids) assert.deepEqual(rc.stores.find((x) => x.storeId === id).last7, rs[ids.indexOf(id)].last7);
  assert.equal(rc.last7.checks, sum(rc.stores, (x) => x.last7.checks));

  const date = localDate();
  await call(app, 'POST', '/api/a/reconcile/statement', { token, body: { storeId: ids[0], date, lines: [{ amount: 123000, content: 'khong khop' }] } });
  const r = await all('reconcile', `&date=${date}`), rr = await one('reconcile', `&date=${date}`);
  for (const s of r.stores.filter((x) => ids.includes(x.storeId))) { const x = rr[ids.indexOf(s.storeId)].transfer; assert.deepEqual([s.systemTotal, s.count], [x.systemTotal, x.count]);
    assert.equal(s.statement?.differs, x.statement ? x.statement.onlySystem.length + x.statement.onlyStatement.length : undefined); }
  assert.ok(r.stores.find((x) => x.storeId === ids[0]).statement); assert.equal(r.shifts.length, sum(rr, (x) => x.shifts.length));

  const p = await all('plans'), ps = await one('plans');
  for (const s of p.stores) assert.equal(s.staff, ps[ids.indexOf(s.storeId)].staff.length);
  assert.ok(p.stores.every((s) => s.perDay.length === 7 && s.required === false && s.missing === 0)); // giỏ QR, không bảo vệ
  await app.close();
});

test('Toàn chuỗi: thiếu người chỉ báo ở chi nhánh cần thu ngân hoặc bảo vệ', async () => {
  const app = await makeApp({ demo: true });
  app.ctx.db.prepare("UPDATE store_config SET payment_source = 'counter', guard_check = 1").run();
  app.ctx.db.prepare('DELETE FROM shift_plans').run();
  const token = (await adminLogin(app)).body.token;
  const p = (await get(app, token, 'plans', 'all')).body;
  assert.ok(p.stores.length && p.stores.every((s) => s.required && s.missing >= 2 && s.missing <= 14));
  await app.close();
});

test('Toàn chuỗi: quản trị chi nhánh luôn bị khóa ở chi nhánh của mình; thao tác ghi không nhận "all"', async () => {
  const { app, db, token } = await setup();
  await call(app, 'POST', '/api/a/users', { token, body: { role: 'branch_admin', name: 'QL Q7', storeId: 'Q7', password: 'Matkhau123' } });
  const id = db.prepare("SELECT id FROM staff WHERE name = 'QL Q7'").get().id;
  const branch = (await adminLogin(app, id, 'Matkhau123')).body.token; assert.ok(branch);
  for (const path of PATHS) {
    for (const v of ['all', 'ALL']) {
      const r = await get(app, branch, path, v);
      if (r.status !== 200) { assert.ok([403, 404].includes(r.status), `${path} ${r.status}`); continue; }
      assert.deepEqual(r.body, (await get(app, branch, path, 'Q7')).body, path);
      assert.ok(!r.body.stores && !r.body.byStore, path);
      const list = r.body.transactions || r.body.orders || r.body.items || r.body.recent || [];
      assert.ok(list.every((x) => (x.storeId ?? 'Q7') === 'Q7'), path);
    }
  }
  assert.equal((await call(app, 'POST', '/api/a/stores', { token, body: { id: 'all', name: 'Trùng Toàn chuỗi' } })).body.error, 'BAD_ID');
  const before = JSON.stringify(db.prepare('SELECT * FROM shift_plans ORDER BY store_id, staff_id, date').all());
  for (const [m, path, body] of [['PUT', 'plans', { storeId: 'all', plans: [] }], ['POST', 'reconcile/statement', { storeId: 'all', date: localDate(), lines: [{ amount: 1, content: 'x' }] }], ['PUT', 'unknown-barcodes', { storeId: 'all', barcode: '8930000000017', status: 'resolved' }]])
    assert.ok((await call(app, m, `/api/a/${path}`, { token, body })).status >= 400, path);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM shift_plans ORDER BY store_id, staff_id, date').all()), before);
  await app.close();
});
