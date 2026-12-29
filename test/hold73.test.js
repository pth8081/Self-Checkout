// Bản 7.3: khóa sửa giỏ 5 phút sau khi thu ngân quét mã; nhật ký thao tác giữ tối thiểu 24 tháng.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, adminLogin, barcodeOf } from './helpers.js';
import { setSetting } from '../server/db.js';
import { sweepStaleCarts } from '../server/services/core.js';
import { retentionConfig, runRetention } from '../server/services/retention.js';

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
async function setup() {
  const app = await makeApp({ basket: true }); const { db } = app.ctx;
  const admin = (await adminLogin(app)).body.token;
  const key = (await call(app, 'POST', '/api/a/pos/keys', { token: admin, body: { name: 'POS' } })).body.key;
  const device = 'dev-hold73-1234567890', sid = (await call(app, 'POST', '/api/c/sessions', { device, body: { storeId: 'Q7' } })).body.session.id;
  const c = (m, url, body) => call(app, m, `/api/c${url}`, { device, body });
  await c('POST', `/sessions/${sid}/ops`, { ops: [{ id: 'o1', type: 'scan', barcode: barcodeOf(app, 'Q7', 'SUA01') }] });
  const lock = (ref) => c('POST', `/sessions/${sid}/basket`, { ref });
  const fetch = (ref, point = 'SP-Q7') => call(app, 'GET', `/api/pos/v1/baskets/${ref}?pointCode=${point}`, { token: key });
  const view = async () => (await c('GET', `/sessions/${sid}`)).body.session.transaction;
  const at = (min) => db.prepare('UPDATE transactions SET pos_seen_at = ?').run(ago(min));
  return { app, db, admin, key, sid, c, lock, fetch, view, at };
}

test('thu ngân quét mã: khách không sửa giỏ được trong 5 phút, sau đó tự mở', async () => {
  const { app, sid, c, lock, fetch, view, at, db } = await setup();
  await lock('Q7-HOLD222');
  assert.equal((await view()).editHoldSeconds, 0);
  assert.equal((await fetch('Q7-HOLD222', 'SAI')).status, 409); assert.equal((await view()).editHoldSeconds, 0); // sai mã điểm không khóa
  const body = (await fetch('Q7-HOLD222')).body;
  assert.equal('editHoldSeconds' in body, false); // API với Dsmart POS không đổi
  const h = (await view()).editHoldSeconds; assert.ok(h > 295 && h <= 300, String(h));
  for (const r of [await c('POST', `/sessions/${sid}/unlock`), await lock('Q7-HOLD333'), await c('POST', `/sessions/${sid}/abandon`), await c('POST', '/sessions', { storeId: 'Q7', fresh: true })]) {
    assert.equal(r.status, 409); assert.equal(r.body.error, 'SCANNED');
  }
  assert.equal((await lock('Q7-HOLD222')).status, 200); // gửi lại đúng mã cũ vẫn được
  assert.equal(db.prepare("SELECT COUNT(*) n FROM transactions WHERE status = 'awaiting_counter'").get().n, 1);
  at(4.5); assert.equal((await c('POST', `/sessions/${sid}/unlock`)).body.error, 'SCANNED');
  const first = db.prepare('SELECT pos_fetched_at p FROM transactions').get().p;
  await fetch('Q7-HOLD222'); assert.ok((await view()).editHoldSeconds > 295); // quét lại: tính từ lần gần nhất
  assert.equal(db.prepare('SELECT pos_fetched_at p FROM transactions').get().p, first);
  at(5.1); assert.equal((await view()).editHoldSeconds, 0);
  assert.equal((await c('POST', `/sessions/${sid}/unlock`)).status, 200);
  await fetch('Q7-HOLD222'); assert.equal((await lock('Q7-HOLD444')).status, 200); // quét mã đã bỏ không khóa giỏ
  await app.close();
});

test('đang khóa sửa giỏ vẫn báo thanh toán được', async () => {
  const { app, key, lock, fetch, view } = await setup();
  const t = (await lock('Q7-HOLD222')).body.transaction; await fetch('Q7-HOLD222');
  const r = await call(app, 'POST', '/api/pos/v1/baskets/Q7-HOLD222/paid', { token: key, body: { pointCode: 'SP-Q7', posOrderRef: 'H1', amount: t.total, method: 'cash' } });
  assert.equal(r.status, 200); assert.equal((await view()).status, 'paid'); assert.ok(!(await view()).editHoldSeconds);
  await app.close();
});

test('nhật ký thao tác giữ tối thiểu 24 tháng, kể cả khi bản trước đã lưu số nhỏ hơn', async () => {
  const { app, db, admin } = await setup();
  const put = (auditMonths) => call(app, 'PUT', '/api/a/integrations/retention', { token: admin, body: { auditMonths } });
  for (const v of [1, 6, 23]) { const r = await put(v); assert.equal(r.status, 400); assert.match(r.body.message, /Nhật ký thao tác \(tháng\) phải từ 24/); }
  for (const v of [24, 60, 0]) assert.equal((await put(v)).body.config.auditMonths, v);
  setSetting(db, 'retention', { auditMonths: 6 });
  assert.equal(retentionConfig(db).auditMonths, 24);
  const add = (days) => db.prepare("INSERT INTO audit_events(ts,actor_type,actor_id,action) VALUES(?,'system','T73','t73')").run(ago(days * 1440));
  add(400); add(800); runRetention(app.ctx);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_events WHERE action = 't73'").get().n, 1);
  await app.close();
});

test('thu ngân quét lại gần cuối hạn 30 phút: mã không hết hạn khi giỏ còn đang khóa', async () => {
  const { app, db, lock, fetch, view, at } = await setup();
  await lock('Q7-HOLD222'); await fetch('Q7-HOLD222');
  db.prepare('UPDATE scan_sessions SET last_activity = ?').run(ago(31)); db.prepare('UPDATE transactions SET pos_fetched_at = ?').run(ago(31));
  await fetch('Q7-HOLD222'); sweepStaleCarts(app.ctx); assert.equal((await view()).status, 'awaiting_counter');
  at(5.1); sweepStaleCarts(app.ctx); assert.equal(db.prepare('SELECT cancel_reason r FROM transactions').get().r, 'expired');
  await app.close();
});
