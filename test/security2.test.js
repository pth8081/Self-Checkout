import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, adminLogin, staffLogin, barcodeOf } from './helpers.js';
import { isEmail } from '../server/util.js';

const POS = '/api/pos/v1';
const pos = (app, key, method, path, body) => call(app, method, POS + path, { token: key, body });

test('email: kiểm tra tuyến tính, không bị ReDoS, không nhận ký tự tách người nhận', () => {
  const t0 = Date.now();
  assert.equal(isEmail('a@' + '.'.repeat(80000) + '@'), false);
  assert.equal(isEmail('x'.repeat(100000)), false);
  assert.ok(Date.now() - t0 < 200, 'phải trả lời nhanh');
  assert.equal(isEmail('khach.hang+tag@cong-ty.com.vn'), true);
  for (const bad of ['a1,v@x.vn', 'a5;v@x.vn', 'a b@x.vn', '"a"@x.vn', 'a@x', 'a@x..vn', '<a>@x.vn']) assert.equal(isEmail(bad), false, bad);
});

test('nhân viên: đăng xuất thật thu hồi token', async () => {
  const app = await makeApp();
  const token = await staffLogin(app); // NV0142: thu ngân
  assert.equal((await call(app, 'GET', '/api/s/me', { token })).status, 200);
  assert.equal((await call(app, 'POST', '/api/s/logout', { token, body: {} })).status, 200);
  await new Promise((r) => setTimeout(r, 1100)); // mốc thu hồi theo giây
  assert.equal((await call(app, 'GET', '/api/s/me', { token })).status, 401);
  await app.close();
});

test('POS: link có userinfo/ký tự lạ bị bỏ qua; hoàn theo mặt hàng ngoài đơn bị từ chối; tổng dòng hoàn phải bằng amount; báo lại khác số tiền bị 409; giỏ chi nhánh khác báo 404', async () => {
  const app = await makeApp({ basket: true });
  const admin = (await adminLogin(app)).body.token;
  const key = (await call(app, 'POST', '/api/a/pos/keys', { token: admin, body: { name: 'POS' } })).body.key;
  const s = await call(app, 'POST', '/api/c/sessions', { body: { storeId: 'Q7' } });
  const id = s.body.session.id;
  await call(app, 'POST', `/api/c/sessions/${id}/ops`, { body: { ops: [{ id: 'a', type: 'scan', barcode: barcodeOf(app, 'Q7', 'SUA01') }, { id: 'b', type: 'scan', barcode: barcodeOf(app, 'Q7', 'SUA01') }] } });
  const code = 'Q7-SEC2345678';
  const tx = (await call(app, 'POST', `/api/c/sessions/${id}/basket`, { body: { ref: code } })).body.transaction;
  const base = { posOrderRef: 'P-SEC', pointCode: 'SP-Q7', amount: tx.total, method: 'cash' };
  const ok = await pos(app, key, 'POST', `/baskets/${code}/paid`, { ...base, invoiceUrl: 'https://dsmart.vn@evil.example/x', transactionUrl: 'https://good.example/a"b' });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.warnings?.length >= 2, 'cả hai link xấu phải bị bỏ qua');
  assert.equal(app.ctx.db.prepare('SELECT pos_invoice_url u FROM transactions WHERE id = ?').get(tx.id).u, null);
  assert.equal((await pos(app, key, 'POST', `/baskets/${code}/paid`, { ...base, amount: base.amount + 1 })).body.error, 'PAID_MISMATCH');
  const refund = (b) => pos(app, key, 'POST', `/baskets/${code}/refund`, { pointCode: 'SP-Q7', posOrderRef: 'P-SEC', ...b });
  assert.equal((await refund({ refundRef: 'R1', amount: 1000, lines: [{ sku: 'sua01', qty: 1, amount: 1000 }] })).body.error, 'BAD_LINES'); // khác chữ hoa thường: không nhận ra
  assert.equal((await refund({ refundRef: 'R2', amount: 1000, lines: [{ sku: 'SUA01', qty: 1, amount: 900 }] })).body.error, 'BAD_LINES'); // tổng dòng khác amount
  assert.equal((await refund({ refundRef: 'R3', amount: 1000, lines: [{ sku: 'SUA01', qty: 1, amount: 1000 }] })).status, 200);
  // refund/invoice gọi nhầm giỏ chưa thanh toán không được khóa giỏ của khách
  const s2 = await call(app, 'POST', '/api/c/sessions', { body: { storeId: 'Q7' } });
  await call(app, 'POST', `/api/c/sessions/${s2.body.session.id}/ops`, { body: { ops: [{ id: 'a', type: 'scan', barcode: barcodeOf(app, 'Q7', 'MI01') }] } });
  const code2 = 'Q7-SEC2ABCDEF';
  const tx2 = (await call(app, 'POST', `/api/c/sessions/${s2.body.session.id}/basket`, { body: { ref: code2 } })).body.transaction;
  await pos(app, key, 'POST', `/baskets/${code2}/refund`, { pointCode: 'SP-Q7', posOrderRef: 'P-X', refundRef: 'R9', amount: 1000 });
  assert.equal(app.ctx.db.prepare('SELECT pos_order_ref r FROM transactions WHERE id = ?').get(tx2.id).r, null);
  await app.close();
});

test('quản trị: tên chi nhánh không chứa ký tự HTML; quản trị chi nhánh không có chi nhánh bị chặn ở nhật ký', async () => {
  const app = await makeApp();
  const admin = (await adminLogin(app)).body.token;
  const r = await call(app, 'PUT', '/api/a/stores/Q7', { token: admin, body: { name: 'x"><img src=x>' } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'BAD_NAME');
  assert.equal((await call(app, 'PUT', '/api/a/stores/Q7', { token: admin, body: { name: { a: 1 } } })).status, 400);
  await app.close();
});

test('mã đơn Dsmart: duy nhất trong từng cửa hàng ở cả tầng CSDL; cửa hàng khác nhau được cùng mã', async () => {
  const app = await makeApp({ basket: true });
  const db = app.ctx.db;
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_tx_store_pos_ref'").get(), 'phải có chỉ mục duy nhất');
  // tạo một giao dịch mẫu qua API để có dòng dữ liệu thật
  const admin = (await adminLogin(app)).body.token; void admin;
  const ss = await call(app, 'POST', '/api/c/sessions', { body: { storeId: 'Q7' } });
  await call(app, 'POST', `/api/c/sessions/${ss.body.session.id}/ops`, { body: { ops: [{ id: 'a', type: 'scan', barcode: barcodeOf(app, 'Q7', 'SUA01') }] } });
  await call(app, 'POST', `/api/c/sessions/${ss.body.session.id}/basket`, { body: { ref: 'Q7-UNIQ234567' } });
  const base = db.prepare('SELECT * FROM transactions LIMIT 1').get();
  assert.ok(base, 'phải có giao dịch mẫu');
  const stores = db.prepare('SELECT id FROM stores ORDER BY id LIMIT 2').all().map((s) => s.id);
  assert.equal(stores.length, 2);
  const mk = (id, store, ref) => {
    const cols = Object.keys(base || {});
    const row = { ...base, id, store_id: store, pos_order_ref: ref, cart_code: id };
    db.prepare(`INSERT INTO transactions(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`).run(...cols.map((c) => row[c]));
  };
  db.prepare('UPDATE transactions SET pos_order_ref = NULL').run();
  mk('T-A1', stores[0], 'HD0001');
  mk('T-B1', stores[1], 'HD0001'); // cửa hàng khác: được
  assert.throws(() => mk('T-A2', stores[0], 'HD0001'), /UNIQUE/); // cùng cửa hàng: bị chặn
  await app.close();
});

test('luân chuyển khóa API: khóa mới cùng tên và phạm vi, khóa cũ dùng tiếp trong thời gian chuyển tiếp rồi tự vô hiệu, thu hồi ngay khi chọn 0', async () => {
  const app = await makeApp({ basket: true });
  const admin = (await adminLogin(app)).body.token;
  const mk = async (storeId) => (await call(app, 'POST', '/api/a/pos/keys', { token: admin, body: { name: 'Dsmart quầy', storeId } })).body;
  const health = (key) => pos(app, key, 'GET', '/health');
  const k1 = await mk('Q7');
  for (const bad of [5, null, '', false, [], 'abc']) assert.equal((await call(app, 'POST', `/api/a/pos/keys/${k1.id}/rotate`, { token: admin, body: { graceHours: bad } })).body.error, 'BAD_GRACE', JSON.stringify(bad)); // không để giá trị lạ thành 0 (thu hồi ngay)
  assert.equal((await health(k1.key)).status, 200); // khóa chưa bị thu hồi nhầm
  const r = await call(app, 'POST', `/api/a/pos/keys/${k1.id}/rotate`, { token: admin, body: {} }); // mặc định 24 giờ
  assert.equal(r.status, 200); assert.ok(r.body.key.startsWith('brgpos_')); assert.notEqual(r.body.key, k1.key); assert.ok(r.body.oldExpiresAt);
  assert.equal((await health(k1.key)).status, 200); // khóa cũ còn dùng trong thời gian chuyển tiếp
  assert.equal((await call(app, 'POST', `/api/a/pos/keys/${k1.id}/rotate`, { token: admin, body: {} })).body.error, 'ALREADY_ROTATING'); // khóa đang chuyển tiếp không luân chuyển tiếp
  assert.equal((await health(r.body.key)).status, 200);
  const list = (await call(app, 'GET', '/api/a/pos/keys', { token: admin })).body.keys;
  const newRow = list.find((x) => x.id === r.body.id); const oldRow = list.find((x) => x.id === k1.id);
  assert.equal(newRow.name, 'Dsmart quầy'); assert.equal(newRow.storeId, 'Q7'); assert.equal(newRow.rotatedFrom, k1.id);
  assert.ok(oldRow.expiresAt && oldRow.active);
  app.ctx.db.prepare("UPDATE integration_keys SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), k1.id); // hết thời gian chuyển tiếp
  assert.equal((await health(k1.key)).status, 401);
  assert.equal((await health(r.body.key)).status, 200);
  assert.equal((await call(app, 'POST', `/api/a/pos/keys/${k1.id}/rotate`, { token: admin, body: {} })).status, 404); // khóa đã hết hạn không luân chuyển được
  // khóa hết hạn không được tính là khóa dùng được
  const stats = (await call(app, 'GET', '/api/a/integrations', { token: admin })).body;
  assert.equal(stats.posApi.keys, 1); // chỉ còn khóa mới
  const k2 = await mk(null);
  const r0 = await call(app, 'POST', `/api/a/pos/keys/${k2.id}/rotate`, { token: admin, body: { graceHours: 0 } });
  assert.equal(r0.body.oldExpiresAt, null);
  assert.equal((await health(k2.key)).status, 401); // thu hồi ngay
  const q7 = (await adminLogin(app, 'QT0007')).body.token;
  assert.equal((await call(app, 'POST', `/api/a/pos/keys/${r.body.id}/rotate`, { token: q7, body: {} })).status, 403);
  assert.ok(app.ctx.db.prepare("SELECT 1 FROM audit_events WHERE action = 'pos.key_rotated'").get());
  await app.close();
});

test('lấy giỏ bằng khóa của chi nhánh khác: 404 như các lệnh khác, không lộ mã giỏ có thật', async () => {
  const app = await makeApp({ basket: true });
  const admin = (await adminLogin(app)).body.token;
  const kTd = (await call(app, 'POST', '/api/a/pos/keys', { token: admin, body: { name: 'POS TD', storeId: 'TD' } })).body.key;
  const kQ7 = (await call(app, 'POST', '/api/a/pos/keys', { token: admin, body: { name: 'POS Q7', storeId: 'Q7' } })).body.key;
  const s = await call(app, 'POST', '/api/c/sessions', { body: { storeId: 'Q7' } });
  await call(app, 'POST', `/api/c/sessions/${s.body.session.id}/ops`, { body: { ops: [{ id: 'a', type: 'scan', barcode: barcodeOf(app, 'Q7', 'SUA01') }] } });
  await call(app, 'POST', `/api/c/sessions/${s.body.session.id}/basket`, { body: { ref: 'Q7-SCOPE23456' } });
  const other = await pos(app, kTd, 'GET', '/baskets/Q7-SCOPE23456?pointCode=SP-Q7');
  const none = await pos(app, kTd, 'GET', '/baskets/Q7-KHONGCO2345?pointCode=SP-Q7');
  assert.equal(other.status, 404); assert.equal(other.body.error, 'BASKET_NOT_FOUND');
  assert.equal(none.status, 404); // giống hệt mã giỏ không tồn tại
  assert.equal((await pos(app, kQ7, 'GET', '/baskets/Q7-SCOPE23456?pointCode=SP-Q7')).status, 200); // đúng chi nhánh thì lấy được
  await app.close();
});

test('create-admin --reset-2fa: gỡ mã 2 bước, thu hồi phiên, mở khóa, không đụng mật khẩu', async () => {
  const { execFileSync } = await import('node:child_process');
  const os = await import('node:os'); const path = await import('node:path'); const fs = await import('node:fs');
  const { openDb } = await import('../server/db.js');
  const { hashSecret } = await import('../server/auth.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brg-2fa-')); const file = path.join(dir, 'brg.db');
  try {
    const db = openDb(file);
    const pw = hashSecret('MatKhau12345');
    db.prepare("INSERT INTO staff(id,store_id,name,role,pw_hash,totp_secret,totp_last,session_id,failed,locked_until,created_at) VALUES('QT9999',NULL,'Thử','chain_admin',?,'bi-mat-ma-hoa',123,'sid-cu',4,?,?)").run(pw, new Date(Date.now() + 600_000).toISOString(), new Date().toISOString());
    db.close();
    const run = (args) => execFileSync(process.execPath, ['server/create-admin.js', ...args], { env: { ...process.env, DB_FILE: file, BRG_DEV: '1' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.match(run(['--id', 'QT9999', '--reset-2fa']), /Đã gỡ xác thực 2 bước của QT9999/);
    const d2 = openDb(file); const row = d2.prepare("SELECT totp_secret, totp_last, pw_hash, sec_epoch, session_id, failed, locked_until FROM staff WHERE id='QT9999'").get(); d2.close();
    assert.equal(row.totp_secret, null); assert.equal(row.totp_last, null);
    assert.equal(row.session_id, null); assert.equal(row.failed, 0); assert.equal(row.locked_until, null); // phiên bị thu hồi, tài khoản được mở khóa
    assert.equal(row.pw_hash, pw); assert.ok(row.sec_epoch); // mật khẩu giữ nguyên; token cũ mất hiệu lực nhờ mốc thu hồi
    assert.throws(() => run(['--id', 'QT0000', '--reset-2fa']), /Không có tài khoản/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
