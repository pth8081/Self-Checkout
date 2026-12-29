// Bản 7.1: các lỗ hổng nghiệp vụ mức trung bình.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, adminLogin, staffLogin, barcodeOf } from './helpers.js';
import { setSetting } from '../server/db.js';

async function setup() {
  const app = await makeApp({ basket: true }); const { db } = app.ctx;
  const admin = (await adminLogin(app)).body.token;
  const a = (m, url, body) => call(app, m, `/api/a${url}`, { token: admin, body });
  const key = (await a('POST', '/pos/keys', { name: 'POS' })).body;
  let n = 0;
  const lock = async () => { // khách tạo giỏ QR
    const device = `dev-gap71-${++n}-1234567890`; const s = (await call(app, 'POST', '/api/c/sessions', { device, body: { storeId: 'Q7' } })).body.session;
    await call(app, 'POST', `/api/c/sessions/${s.id}/ops`, { device, body: { ops: [{ id: `o${n}`, type: 'scan', barcode: barcodeOf(app, 'Q7', 'SUA01') }] } });
    const r = (await call(app, 'POST', `/api/c/sessions/${s.id}/basket`, { device, body: { ref: `Q7-GAPS${2222 + n}` } })).body.transaction;
    return { device, ...r };
  };
  const pay = async (t, body) => { const r = await call(app, 'POST', `/api/pos/v1/baskets/${t.code}/paid`, { token: key.key, body: { pointCode: 'SP-Q7', posOrderRef: `P-${t.code}`, amount: t.total, ...body } }); assert.equal(r.status, 200, JSON.stringify(r.body)); };
  return { app, db, a, key, lock, pay };
}

test('đơn trả bằng tiền mặt và thẻ đếm là một giao dịch', async () => {
  const { app, a, lock, pay } = await setup();
  const t = await lock();
  await pay(t, { payments: [{ method: 'cash', amount: 10000 }, { method: 'card', amount: t.total - 10000 }] });
  assert.equal((await a('GET', '/overview')).body.tiles.transactions, 1);
  const all = (await a('GET', '/today?storeId=all')).body;
  assert.equal(all.tiles.transactions, 1); assert.equal(all.tiles.revenue, t.total);
  assert.equal(all.byStore.find((x) => x.storeId === 'Q7').transactions, 1);
  await app.close();
});

test('hàng thêm ở quầy chỉ tính trên đơn có danh sách hàng', async () => {
  const { app, a, lock, pay } = await setup();
  await pay(await lock(), { method: 'cash' });
  let r = (await a('GET', '/reports')).body.totals;
  assert.equal(r.tx, 1); assert.equal(r.lineTx, 0); assert.equal(r.extraRate, null);
  const t = await lock();
  await pay(t, { method: 'cash', lines: [{ sku: 'SUA01', name: 'Sữa', qty: 3, unitPrice: t.total, amount: t.total * 3 }] });
  r = (await a('GET', '/reports')).body.totals;
  assert.equal(r.tx, 2); assert.equal(r.lineTx, 1); assert.equal(r.extraTx, 1); assert.equal(r.extraRate, 1);
  await app.close();
});

test('bật giỏ QR phải có khóa API; khóa sắp hết hạn hoặc thiếu khóa thì cảnh báo', async () => {
  const { app, db, a, key } = await setup();
  const warn = async () => (await a('GET', '/overview')).body.alerts.posKeys;
  assert.deepEqual(await warn(), { missing: [], expiring: [] });
  await a('DELETE', `/pos/keys/${key.id}`);
  assert.equal((await a('PUT', '/stores/Q1', { enabled: true })).body.error, 'NO_POS_KEY');
  assert.ok((await warn()).missing.some((x) => x.id === 'Q7'));
  db.prepare("UPDATE store_config SET checkout_mode = 'classic' WHERE store_id = 'Q7'").run();
  assert.equal((await a('PUT', '/stores/Q7/config', { checkoutMode: 'basket' })).body.error, 'NO_POS_KEY');
  const k = (await a('POST', '/pos/keys', { name: 'Mới' })).body;
  assert.equal((await a('PUT', '/stores/Q1', { enabled: true })).status, 200);
  assert.equal((await a('PUT', '/stores/Q7/config', { checkoutMode: 'basket' })).status, 200);
  const n = (await a('POST', `/pos/keys/${k.id}/rotate`, { graceHours: 24 })).body;
  assert.ok((await warn()).expiring.some((x) => x.id === 'Q7')); // Dsmart POS chưa dùng khóa mới
  await call(app, 'GET', '/api/pos/v1/baskets/Q7-KHONGCO22?pointCode=SP-Q7', { token: n.key });
  assert.deepEqual(await warn(), { missing: [], expiring: [] });
  await app.close();
});

test('nhật ký lọc trên toàn bộ dữ liệu và xem tiếp được', async () => {
  const { app, db, a } = await setup();
  db.prepare('DELETE FROM audit_events').run();
  const ins = db.prepare('INSERT INTO audit_events(ts,store_id,actor_type,actor_id,action,entity,entity_id,data) VALUES(?,?,?,?,?,?,?,?)');
  ins.run('2026-01-05T16:59:00.000Z', 'Q7', 'staff', 'NV0142', 'shift.ended', 'shift', '1', null); // 23:59 ngày 05/01 giờ Việt Nam
  ins.run('2026-01-05T17:00:00.000Z', 'Q7', 'staff', 'NV0142', 'shift.started', 'shift', '2', null); // 00:00 ngày 06/01
  for (let i = 0; i < 250; i++) ins.run('2026-02-01T03:00:00.000Z', 'TD', 'admin', 'QT0001', 'admin.login', 'staff', 'QT0001', null);
  const g = async (q) => (await a('GET', `/audit?${q}`)).body;
  assert.equal((await g('kind=staff')).events.length, 2);
  assert.deepEqual((await g('from=2026-01-05&to=2026-01-05')).events.map((e) => e.entityId), ['1']);
  assert.equal((await g('q=nv0142&action=shift.started')).events.length, 1);
  assert.equal((await g(`q=${encodeURIComponent('kết thúc')}&actions=shift.ended`)).events.length, 1);
  assert.equal((await g('q=%25zz')).events.length, 0);
  assert.equal((await g('from=abc')).error, 'BAD_DATE');
  const seen = new Set(); let next = ''; let pages = 0;
  do { const r = await g(`limit=100${next ? `&before=${next}` : ''}`); r.events.forEach((e) => seen.add(e.id)); next = r.next; pages++; } while (next && pages < 9);
  assert.equal(seen.size, 252); assert.equal(pages, 3);
  await app.close();
});

test('Mã điểm, bật tắt chi nhánh, thời hạn giữ dữ liệu: nhập lại mật khẩu và ghi giá trị trước sau', async () => {
  const { app, db, a } = await setup();
  const admin = (await adminLogin(app)).body.token;
  setSetting(db, 'security', { requireReauth: true });
  const put = (url, payload, pw) => app.inject({ method: 'PUT', url: `/api/a${url}`, payload, headers: { authorization: `Bearer ${admin}`, ...(pw ? { 'x-reauth': pw } : {}) } }).then((r) => JSON.parse(r.body));
  const last = () => JSON.parse(db.prepare('SELECT data FROM audit_events ORDER BY id DESC LIMIT 1').get().data);
  for (const [u, b] of [['/stores/Q7', { posCode: 'SP-2' }], ['/stores/Q7', { enabled: false }], ['/integrations/retention', { auditMonths: 36 }]]) assert.equal((await put(u, b)).error, 'REAUTH_REQUIRED');
  assert.equal((await put('/stores/Q7', { address: 'Số 1', posCode: 'SP-Q7', enabled: true })).error, undefined); // không đổi Mã điểm, trạng thái: không hỏi
  await put('/stores/Q7', { posCode: 'SP-2' }, 'Admin@123');
  assert.deepEqual(last(), { posCode: 'SP-2', before: { posCode: 'SP-Q7' } });
  await put('/integrations/retention', { auditMonths: 36 }, 'Admin@123');
  assert.equal(last().before.auditMonths, 24); assert.equal(last().after.auditMonths, 36);
  await put('/stores/Q7/config', { randomCheckRate: 0.5 });
  assert.equal(typeof last().before.randomCheckRate, 'number'); assert.equal(last().randomCheckRate, 0.5);
  // nhập từ file cũng đổi được Mã điểm: cùng quy tắc
  const post = (url, text, pw) => app.inject({ method: 'POST', url: `/api/a${url}`, payload: { text }, headers: { authorization: `Bearer ${admin}`, ...(pw ? { 'x-reauth': pw } : {}) } }).then((r) => JSON.parse(r.body));
  const storeLog = () => JSON.parse(db.prepare("SELECT data FROM audit_events WHERE action = 'store.updated' AND entity_id = 'Q7' ORDER BY id DESC LIMIT 1").get().data);
  const csv = 'Mã điểm,Tên điểm bán,Mã chi nhánh\nSP-3,Chi nhánh Quận 7,Q7';
  assert.equal((await post('/pos-points/apply', csv)).error, 'REAUTH_REQUIRED');
  assert.equal((await post('/pos-points/apply', csv, 'Admin@123')).assigned, 1);
  assert.deepEqual(storeLog(), { posCode: 'SP-3', before: { posCode: 'SP-2' }, source: 'file' });
  assert.equal((await post('/pos-points/apply', csv)).error, undefined); // không đổi gì thì không hỏi
  assert.equal((await post('/stores/import/apply', 'Mã chi nhánh,Tên chi nhánh,Mã điểm\nQ7,Chi nhánh Quận 7,SP-4', 'Admin@123')).updated, 1);
  assert.deepEqual(storeLog(), { posCode: 'SP-4', before: { posCode: 'SP-3' }, source: 'file' });
  await app.close();
});

test('giỏ QR: app nhân viên không hủy, thu, kiểm tra được; BRG không nhận yêu cầu xuất hóa đơn', async () => {
  const { app, db, lock, pay } = await setup();
  const t = await lock(); const staff = await staffLogin(app);
  const s = (url, body) => call(app, 'POST', `/api/s${url}`, { token: staff, body });
  await s('/shifts/start', { kind: 'sang' });
  for (const [u, b] of [[`/carts/${t.id}/cancel`, {}], [`/carts/${t.id}/collect`, { method: 'cash', cashReceived: 1e7 }], ['/checks', { transactionId: t.id, place: 'counter', result: 'mismatch', action: 'collect_extra', amount: 5000 }]]) assert.equal((await s(u, b)).body.error, 'POS_MODE', u);
  assert.equal(db.prepare('SELECT status FROM transactions WHERE id = ?').get(t.id).status, 'awaiting_counter');
  await pay(t, { method: 'cash' });
  assert.equal((await call(app, 'POST', `/api/c/transactions/${t.id}/invoice`, { device: t.device, body: { email: 'a@b.vn' } })).body.error, 'INVOICE_BY_POS');
  db.prepare("UPDATE store_config SET checkout_mode = 'classic'").run(); // chi nhánh đổi lại quy trình cũ: đơn này vẫn là đơn của Dsmart POS
  assert.equal((await call(app, 'POST', `/api/c/transactions/${t.id}/invoice`, { device: t.device, body: { email: 'a@b.vn' } })).body.error, 'INVOICE_BY_POS');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices WHERE transaction_id = ?').get(t.id).n, 0);
  await app.close();
});

test('đối soát: chuyển khoản do Dsmart POS báo không tính là số liệu quy trình cũ', async () => {
  const { app, a, lock, pay } = await setup();
  await pay(await lock(), { method: 'qr_transfer' });
  const one = (await a('GET', '/reconcile?storeId=Q7')).body.transfer;
  assert.equal(one.count, 1); assert.equal(one.own, 0);
  assert.equal((await a('GET', '/reconcile?storeId=all')).body.stores.find((x) => x.storeId === 'Q7').own, 0);
  await app.close();
});

test('báo thanh toán: amountMatches đúng ngay lần đầu và khi báo lại', async () => {
  const { app, key, lock } = await setup();
  const send = async (t, amount) => (await call(app, 'POST', `/api/pos/v1/baskets/${t.code}/paid`, { token: key.key, body: { pointCode: 'SP-Q7', posOrderRef: `M-${t.code}`, amount, method: 'cash' } })).body;
  const same = await lock();
  for (const dup of [false, true]) { const r = await send(same, same.total); assert.equal(r.duplicate, dup); assert.equal(r.amountMatches, true); }
  const less = await lock();
  for (const dup of [false, true]) { const r = await send(less, less.total - 1000); assert.equal(r.duplicate, dup); assert.equal(r.amountMatches, false); }
  await app.close();
});
