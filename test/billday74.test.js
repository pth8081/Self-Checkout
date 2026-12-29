// Bản 7.4: bill và doanh thu tính vào ngày thu ngân quét mã, kể cả khi Dsmart POS báo thanh toán muộn sang ngày khác.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, adminLogin, barcodeOf } from './helpers.js';
import { localDate } from '../server/util.js';

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const DAY = 24 * 60;
async function setup() {
  const app = await makeApp({ basket: true }); const { db } = app.ctx;
  const admin = (await adminLogin(app)).body.token;
  const key = (await call(app, 'POST', '/api/a/pos/keys', { token: admin, body: { name: 'POS' } })).body.key;
  const device = 'dev-bill74-1234567890', sid = (await call(app, 'POST', '/api/c/sessions', { device, body: { storeId: 'Q7' } })).body.session.id;
  const c = (m, url, body) => call(app, m, `/api/c${url}`, { device, body });
  await c('POST', `/sessions/${sid}/ops`, { ops: [{ id: 'o1', type: 'scan', barcode: barcodeOf(app, 'Q7', 'SUA01') }] });
  const total = (await c('POST', `/sessions/${sid}/basket`, { ref: 'Q7-DAY2345' })).body.session.transaction.total;
  const fetch = () => call(app, 'GET', '/api/pos/v1/baskets/Q7-DAY2345?pointCode=SP-Q7', { token: key });
  const paid = (extra = {}) => call(app, 'POST', '/api/pos/v1/baskets/Q7-DAY2345/paid', { token: key, body: { pointCode: 'SP-Q7', posOrderRef: 'HD-1', amount: total, method: 'cash', ...extra } });
  const revenue = async (at) => (await call(app, 'GET', `/api/a/reports?storeId=Q7&from=${localDate(at)}&to=${localDate(at)}`, { token: admin })).body;
  const tx = () => db.prepare("SELECT * FROM transactions WHERE cart_code = 'Q7-DAY2345'").get();
  return { app, db, admin, c, fetch, paid, revenue, tx, total };
}
const sumOf = (r) => JSON.stringify(r);

test('báo thanh toán muộn sang hôm sau: bill và doanh thu theo ngày thu ngân quét mã', async () => {
  const { app, db, admin, c, fetch, paid, revenue, tx, total } = await setup();
  await fetch();
  const scanned = ago(DAY); db.prepare('UPDATE transactions SET pos_fetched_at = ?, pos_seen_at = ?').run(ago(DAY + 1), scanned);
  assert.equal((await paid()).status, 200);
  const t = tx(); assert.equal(t.bill_at, scanned); assert.ok(t.paid_at > ago(1)); // giờ nhận báo vẫn giữ để xem đơn và gửi email
  assert.equal(db.prepare('SELECT collected_at c FROM payments').get().c, scanned);
  assert.ok(sumOf(await revenue(scanned)).includes(`"revenue":${total}`)); assert.ok(!sumOf(await revenue(ago(0))).includes(`"revenue":${total}`));
  assert.equal((await c('GET', '/history')).body.orders[0].paidAt, scanned);
  assert.equal((await c('GET', `/transactions/${t.id}/bill`)).body.bill.paidAt, scanned);
  const d = (await call(app, 'GET', `/api/a/transactions/${t.id}`, { token: admin })).body;
  assert.ok(JSON.stringify(d).includes('Báo muộn: bill và doanh thu tính vào ngày thu ngân quét mã'));
  assert.equal((await paid()).status, 200); assert.equal(tx().bill_at, scanned); // Dsmart POS gửi lại: không đổi
  await app.close();
});

test('mã đã hết hạn rồi hôm sau mới báo thu: vẫn theo ngày quét', async () => {
  const { app, db, fetch, paid, tx } = await setup();
  await fetch(); const scanned = ago(DAY);
  db.prepare("UPDATE transactions SET pos_fetched_at = ?, pos_seen_at = ?, status = 'cancelled', cancel_reason = 'expired'").run(scanned, scanned);
  assert.equal((await paid()).status, 200); assert.equal(tx().status, 'paid'); assert.equal(tx().bill_at, scanned);
  await app.close();
});

test('báo ngay trong ngày hoặc chưa từng quét: giữ giờ nhận báo', async () => {
  const a = await setup(); await a.fetch(); assert.equal((await a.paid({ paidAt: ago(3 * DAY) })).status, 200);
  assert.equal(a.tx().bill_at, null); assert.equal(a.db.prepare('SELECT collected_at c FROM payments').get().c, a.tx().paid_at); await a.app.close();
  const b = await setup(); assert.equal((await b.paid()).status, 200); assert.equal(b.tx().bill_at, null); await b.app.close();
});
