import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeApp, call, adminLogin, barcodeOf, DEVICE } from './helpers.js';
import { AGE_GROUPS } from '../server/services/feedback.js';
import { runRetention } from '../server/services/retention.js';
import { eraseCustomer } from '../server/services/privacy.js';

const other = (n) => `dev-khac-${String(n).padStart(12, '0')}`;
/** Tạo một đơn đã thanh toán ở chi nhánh, trả về mã giao dịch. */
async function paidTx(app, { store = 'Q7', device = DEVICE, pay = true } = {}) {
  const s = (await call(app, 'POST', '/api/c/sessions', { body: { storeId: store, fresh: true }, device })).body.session;
  await call(app, 'POST', `/api/c/sessions/${s.id}/ops`, { body: { ops: [{ id: `op-${s.id}`, type: 'scan', barcode: barcodeOf(app, store, 'SUA01') }] }, device });
  const tx = (await call(app, 'POST', `/api/c/sessions/${s.id}/lock`, { body: { method: 'cash' }, device })).body.transaction;
  if (pay) app.ctx.db.prepare(`UPDATE transactions SET status = 'paid', paid_at = ? WHERE id = ?`).run(new Date().toISOString(), tx.id);
  return tx.id;
}
const send = (app, id, body, device) => call(app, 'POST', `/api/c/transactions/${id}/feedback`, { body, device });

test('khảo sát: lưu một lần cho mỗi đơn, kiểm tra dữ liệu, chỉ chủ đơn gửi được', async () => {
  const app = await makeApp();
  const unpaid = await paidTx(app, { pay: false, device: other(1) });
  assert.equal((await send(app, unpaid, { satisfied: true }, other(1))).body.error, 'NOT_PAID');
  const id = await paidTx(app);
  assert.equal((await send(app, id, { satisfied: true }, other(2))).status, 404, 'thiết bị khác không gửi được');
  assert.equal((await send(app, id, {})).body.error, 'BAD_FEEDBACK');
  assert.equal((await send(app, id, { satisfied: 'yes' })).body.error, 'BAD_FEEDBACK');
  assert.equal((await send(app, id, { satisfied: false, ageGroup: '5-9' })).body.error, 'BAD_AGE_GROUP');
  assert.equal((await send(app, id, { satisfied: false, comment: { a: 1 } })).body.error, 'BAD_COMMENT');
  assert.equal((await send(app, id, { satisfied: false, comment: 'x'.repeat(501) })).body.error, 'COMMENT_TOO_LONG');
  const before = (await call(app, 'GET', `/api/c/transactions/${id}`)).body.transaction;
  assert.equal(before.hasFeedback, false); assert.ok(before.storeName);
  assert.deepEqual((await send(app, id, { satisfied: false, ageGroup: '40-54', comment: '  Chờ lâu  ' })).body, { ok: true, already: false });
  assert.deepEqual((await send(app, id, { satisfied: true })).body, { ok: true, already: true });
  const row = app.ctx.db.prepare('SELECT fb_satisfied, fb_age, fb_comment FROM transactions WHERE id = ?').get(id);
  assert.deepEqual({ ...row }, { fb_satisfied: 0, fb_age: '40-54', fb_comment: 'Chờ lâu' }, 'lần gửi sau không ghi đè');
  assert.equal((await call(app, 'GET', `/api/c/transactions/${id}`)).body.transaction.hasFeedback, true);
  const happy = await paidTx(app);
  await send(app, happy, { satisfied: true, comment: 'không lưu' });
  assert.equal(app.ctx.db.prepare('SELECT fb_comment FROM transactions WHERE id = ?').get(happy).fb_comment, null, 'hài lòng thì không lưu nhận xét');
  await app.close();
});

test('báo cáo đánh giá: tổng, chi nhánh, nhóm tuổi, lọc, phân quyền, CSV', async () => {
  const app = await makeApp();
  const { db } = app.ctx;
  const store2 = db.prepare(`SELECT id FROM stores WHERE id <> 'Q7' AND enabled = 1 ORDER BY id`).get().id;
  const base = (await call(app, 'GET', '/api/a/feedback', { token: (await adminLogin(app)).body.token })).body.totals.orders;
  const a = await paidTx(app, { device: other(1) }), b = await paidTx(app, { device: other(2) }), c = await paidTx(app, { device: other(3), store: store2 });
  await paidTx(app, { device: other(4) }); // không đánh giá
  await send(app, a, { satisfied: true, ageGroup: '25-39' }, other(1));
  await send(app, b, { satisfied: false, ageGroup: '65+', comment: '=HYPERLINK("x"), "chờ lâu"' }, other(2));
  await send(app, c, { satisfied: false }, other(3));
  const admin = (await adminLogin(app)).body.token, branch = (await adminLogin(app, 'QT0007')).body.token;
  const get = async (q, token = admin) => (await call(app, 'GET', `/api/a/feedback${q}`, { token })).body;
  const r = await get('');
  assert.deepEqual([r.totals.count, r.totals.satisfied, r.totals.unsatisfied, r.totals.comments, r.totals.orders], [3, 1, 2, 1, base + 4]);
  assert.deepEqual(r.byStore.map((x) => [x.storeId, x.count, x.satisfied]), [['Q7', 2, 1], [store2, 1, 0]]);
  assert.deepEqual(r.byAge.map((x) => [x.id, x.count]), [['25-39', 1], ['65+', 1], ['none', 1]]);
  assert.equal(r.comments[0].transactionId, b); assert.equal(r.comments[0].ageGroup, 'Trên 65');
  assert.equal((await get('?storeId=Q7')).totals.count, 2);
  const none = await get('?age=none'); assert.equal(none.totals.count, 1); assert.equal(none.totals.responseRate, null);
  assert.equal((await get(`?age=${encodeURIComponent('65+')}`)).totals.count, 1);
  assert.equal((await get('?from=2020-01-01&to=2020-01-31')).totals.count, 0);
  assert.equal((await get('?from=2026-01-01&to=2026-12-31')).error, 'RANGE_TOO_LONG');
  assert.equal((await get('?from=2026-99-99&to=2026-99-99')).error, 'BAD_RANGE');
  const own = await get(`?storeId=${store2}`, branch);
  assert.deepEqual(own.byStore.map((x) => x.storeId), ['Q7'], 'quản trị chi nhánh chỉ thấy chi nhánh của mình');
  assert.equal((await call(app, 'GET', '/api/a/feedback')).status, 401);
  const csv = (await call(app, 'GET', '/api/a/feedback.csv', { token: branch })).raw.body;
  assert.ok(csv.includes(`"'=HYPERLINK(""x""), ""chờ lâu"""`), 'nhận xét không chạy như công thức Excel');
  assert.ok(!csv.includes(c), 'CSV của chi nhánh không có đơn của chi nhánh khác');
  const detail = (await call(app, 'GET', `/api/a/transactions/${b}`, { token: branch })).body.feedback;
  assert.equal(detail.satisfied, false); assert.equal(detail.ageGroup, 'Trên 65');
  await app.close();
});

test('nhận xét bị xóa khi hết hạn giữ dữ liệu hoặc khách yêu cầu, số liệu đánh giá vẫn còn', async () => {
  const app = await makeApp();
  const { db } = app.ctx;
  const id = await paidTx(app, { device: other(1) }), id2 = await paidTx(app, { device: other(2) });
  for (const [x, d] of [[id, 1], [id2, 2]]) await send(app, x, { satisfied: false, comment: 'Gọi tôi 0900000000' }, other(d));
  db.prepare('UPDATE transactions SET paid_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', id);
  runRetention(app.ctx);
  const get = (x) => ({ ...db.prepare('SELECT fb_satisfied, fb_comment FROM transactions WHERE id = ?').get(x) });
  assert.deepEqual(get(id), { fb_satisfied: 0, fb_comment: null });
  assert.equal(get(id2).fb_comment, 'Gọi tôi 0900000000');
  db.prepare('INSERT INTO device_emails(device_id,email,verified_at) VALUES(?,?,?)').run(other(2), 'khach@example.com', new Date().toISOString());
  eraseCustomer(app.ctx, 'khach@example.com', { actor: 'QT0001' });
  assert.deepEqual(get(id2), { fb_satisfied: 0, fb_comment: null });
  await app.close();
});

test('nhóm tuổi ở app khách khớp với máy chủ', () => {
  const src = readFileSync(new URL('../public/c/survey.js', import.meta.url), 'utf8');
  const m = /export const AGES = (\[\[.*\]\]);/.exec(src);
  assert.deepEqual(JSON.parse(m[1].replace(/'/g, '"')), AGE_GROUPS);
});
