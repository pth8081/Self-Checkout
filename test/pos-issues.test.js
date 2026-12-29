import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, adminLogin, barcodeOf } from './helpers.js';
import { sweepStaleCarts } from '../server/services/core.js';

const ago = (m) => new Date(Date.now() - m * 60_000).toISOString();
async function setup() {
  const app = await makeApp({ basket: true });
  const db = app.ctx.db;
  const admin = (await adminLogin(app)).body.token;
  const key = (await call(app, 'POST', '/api/a/pos/keys', { token: admin, body: { name: 'POS' } })).body.key;
  let n = 0;
  const pos = (m, path, body) => call(app, m, `/api/pos/v1/baskets/${path}`, { token: key, body });
  const scan = (c, sku, times = 1) => call(app, 'POST', `/api/c/sessions/${c.id}/ops`, { device: c.device, body: { ops: Array.from({ length: times }, () => ({ id: `op${++n}`, type: 'scan', barcode: barcodeOf(app, 'Q7', sku) })) } });
  const lock = async (c, ref) => (await call(app, 'POST', `/api/c/sessions/${c.id}/basket`, { device: c.device, body: { ref } })).body.transaction;
  const cart = async (skus) => {
    const device = `device-issue-${String(++n).padStart(8, '0')}`;
    const id = (await call(app, 'POST', '/api/c/sessions', { device, body: { storeId: 'Q7' } })).body.session.id;
    const c = { id, device };
    for (const [sku, q] of skus) await scan(c, sku, q);
    return c;
  };
  // chờ vài mili giây để hai lần thu không trùng giờ (danh sách thu hai lần xếp theo giờ thu)
  const paid = async (ref, amount, order, x = {}) => { await new Promise((r) => setTimeout(r, 3)); return pos('POST', `${ref}/paid`, { pointCode: 'SP-Q7', posOrderRef: order, amount, method: 'cash', ...x }); };
  const get = (ref, point = 'SP-Q7') => pos('GET', `${ref}?pointCode=${point}`);
  const view = async (c) => (await call(app, 'GET', `/api/c/sessions/${c.id}`, { device: c.device })).body.session;
  const issues = async (q = 'storeId=Q7', token = admin) => (await call(app, 'GET', `/api/a/pos/issues?${q}`, { token })).body;
  const tx = (ref) => db.prepare('SELECT * FROM transactions WHERE cart_code = ?').get(ref);
  return { app, db, admin, pos, scan, lock, cart, paid, get, view, issues, tx };
}

test('mã hết hạn rồi Dsmart POS mới báo đã thu: giỏ đóng lại, không tạo được mã mới cho hàng đã trả', async () => {
  const t = await setup();
  const c = await t.cart([['SUA01', 2]]);
  const b = await t.lock(c, 'Q7-LATE2345');
  t.db.prepare('UPDATE scan_sessions SET last_activity = ?').run(ago(31));
  assert.equal(sweepStaleCarts(t.app.ctx), 1);
  assert.equal((await t.paid('Q7-LATE2345', b.total, 'P1')).status, 200);
  const v = await t.view(c);
  assert.equal(v.status, 'exited'); assert.equal(v.transaction.status, 'paid'); assert.equal(v.carryOver, 0);
  assert.equal((await call(t.app, 'POST', `/api/c/sessions/${c.id}/basket`, { device: c.device, body: { ref: 'Q7-AGAIN234' } })).body.error, 'SESSION_CLOSED');
  const again = (await call(t.app, 'POST', '/api/c/sessions', { device: c.device, body: { storeId: 'Q7' } })).body;
  assert.equal(again.resumed, false); assert.equal(again.session.items.length, 0);
  assert.equal((await t.paid('Q7-LATE2345', b.total, 'P1')).body.duplicate, true); // Dsmart POS thử lại vẫn an toàn
  await t.app.close();
});

test('khách quét thêm rồi Dsmart POS báo thu theo mã cũ: phần đã trả ra khỏi giỏ, phần quét thêm giữ lại ở giỏ mới', async () => {
  const t = await setup();
  const c = await t.cart([['SUA01', 1]]);
  const b = await t.lock(c, 'Q7-FIRST234');
  await call(t.app, 'POST', `/api/c/sessions/${c.id}/unlock`, { device: c.device });
  await t.scan(c, 'SUA01', 2); await t.scan(c, 'MI01', 1);
  await t.lock(c, 'Q7-SECOND23'); // mã mới gồm cả hàng của mã cũ
  assert.equal((await t.paid('Q7-FIRST234', b.total, 'P1')).status, 200);
  assert.equal(t.tx('Q7-SECOND23').status, 'cancelled');
  const v = await t.view(c);
  assert.equal(v.transaction.code, 'Q7-FIRST234'); assert.equal(v.transaction.status, 'paid'); assert.equal(v.carryOver, 3);
  const next = (await call(t.app, 'POST', '/api/c/sessions', { device: c.device, body: { storeId: 'Q7' } })).body;
  assert.equal(next.resumed, true); assert.notEqual(next.session.id, c.id);
  assert.deepEqual(next.session.items.map((i) => [i.sku, i.qty]).sort(), [['MI01', 1], ['SUA01', 2]]);
  const b3 = await t.lock({ id: next.session.id, device: c.device }, 'Q7-THIRD234');
  assert.equal((await t.paid('Q7-THIRD234', b3.total, 'P2')).status, 200);
  assert.equal((await t.issues()).counts.double, 0);
  assert.equal((await t.view(c)).carryOver, 0);
  await t.app.close();
});

test('cả hai mã cũ và mới đều đã thu: cảnh báo thu hai lần, đánh dấu xử lý phải có ghi chú', async () => {
  const t = await setup();
  const c = await t.cart([['SUA01', 1]]);
  const b = await t.lock(c, 'Q7-ONE23456');
  await call(t.app, 'POST', `/api/c/sessions/${c.id}/unlock`, { device: c.device });
  await t.lock(c, 'Q7-TWO23456');
  await t.paid('Q7-TWO23456', b.total, 'P2');
  assert.equal((await t.paid('Q7-ONE23456', b.total, 'P1')).status, 200); // tiền đã thu thật nên vẫn ghi nhận
  const i = await t.issues();
  assert.equal(i.counts.double, 1); assert.equal(i.double[0].otherCode, 'Q7-TWO23456'); assert.equal(i.double[0].code, 'Q7-ONE23456');
  const done = (body, token = t.admin) => call(t.app, 'POST', '/api/a/pos/issues/resolve', { token, body });
  const id = i.double[0].transactionId;
  assert.equal((await done({ kind: 'double', id })).body.error, 'NOTE_REQUIRED');
  assert.equal((await done({ kind: 'double', id, note: 'Đã hoàn tiền' })).status, 200);
  assert.equal((await t.issues()).counts.double, 0);
  await t.app.close();
});

test('báo thanh toán bị từ chối được lưu lại, gộp lần thử lại, tự đóng khi báo lại thành công', async () => {
  const t = await setup();
  const c = await t.cart([['SUA01', 1]]);
  const b = await t.lock(c, 'Q7-REJECT23');
  for (let k = 0; k < 3; k++) assert.equal((await t.paid('Q7-REJECT23', b.total + 0.5, 'P1')).body.error, 'BAD_AMOUNT');
  assert.equal((await t.paid('Q7-REJECT23', b.total, 'P1', { method: 'voucher' })).body.error, 'BAD_METHOD');
  let i = await t.issues();
  assert.equal(i.counts.rejects, 2); assert.equal(i.rejects.find((x) => x.error === 'BAD_AMOUNT').tries, 3);
  assert.match(i.rejects.find((x) => x.error === 'BAD_AMOUNT').message, /nhận được: \d+\.5/);
  assert.equal((await call(t.app, 'GET', '/api/a/overview', { token: t.admin })).body.alerts.posIssues.rejects, 2);
  assert.equal((await t.paid('Q7-REJECT23', b.total, 'P1')).status, 200);
  assert.equal((await t.issues()).counts.rejects, 0);
  // hai máy cùng thu một giỏ, và báo lại với số tiền khác: không tự mất
  assert.equal((await t.paid('Q7-REJECT23', b.total, 'P9')).body.error, 'REF_IN_USE');
  assert.equal((await t.paid('Q7-REJECT23', b.total + 1000, 'P1')).body.error, 'PAID_MISMATCH');
  assert.equal((await t.paid('Q7-REJECT23', b.total, 'P1')).body.duplicate, true);
  assert.equal((await t.issues()).counts.rejects, 2);
  // giỏ không có thật, mã điểm sai, nội dung rỗng: vẫn lưu, không làm hỏng câu trả lời
  assert.equal((await t.paid('Q7-KHONGCO2', 1000, 'P3')).status, 404);
  assert.equal((await t.pos('POST', 'Q7-REJECT23/paid', {})).body.error, 'POINT_REQUIRED');
  i = await t.issues(); assert.equal(i.counts.rejects, 4);
  assert.equal(i.rejects.find((x) => x.code === 'Q7-KHONGCO2').storeId, 'Q7'); // suy ra từ mã điểm
  // quản trị chi nhánh khác không thấy và không đánh dấu được
  const q7 = (await adminLogin(t.app, 'QT0007')).body.token;
  assert.equal((await t.issues('storeId=Q7', q7)).counts.rejects, 4);
  t.db.prepare("UPDATE pos_rejects SET store_id = 'Q1' WHERE id = ?").run(i.rejects[0].id);
  assert.equal((await t.issues('storeId=Q1', q7)).counts?.rejects ?? 3, 3);
  assert.equal((await call(t.app, 'POST', '/api/a/pos/issues/resolve', { token: q7, body: { kind: 'reject', id: i.rejects[0].id, note: 'x' } })).status, 404);
  assert.equal((await call(t.app, 'POST', '/api/a/pos/issues/resolve', { token: q7, body: { kind: 'reject', id: i.rejects[1].id, note: 'Đã đối chiếu' } })).status, 200);
  assert.equal((await t.issues()).counts.rejects, 2);
  await t.app.close();
});

test('thu ngân đã quét giỏ mà chưa báo thanh toán: ghi giờ quét, tính lại hạn mã, hiện trong danh sách cần xử lý', async () => {
  const t = await setup();
  const c = await t.cart([['SUA01', 1]]);
  const b = await t.lock(c, 'Q7-FETCH234');
  const g = await t.get('Q7-FETCH234');
  assert.equal(g.status, 200);
  assert.deepEqual(Object.keys(g.body), ['code', 'pointCode', 'transactionId', 'status', 'posOrderRef', 'createdAt', 'itemCount', 'total', 'items', 'paidAmount', 'billStored']); // API với Dsmart POS không đổi
  assert.ok(t.tx('Q7-FETCH234').pos_fetched_at);
  assert.equal((await t.issues()).counts.unpaid, 0); // mới quét, chưa quá 10 phút
  // khách bấm Thanh toán 31 phút trước nhưng thu ngân vừa quét 15 phút: chưa hết hạn
  t.db.prepare('UPDATE scan_sessions SET last_activity = ?').run(ago(31));
  t.db.prepare('UPDATE transactions SET pos_fetched_at = ?').run(ago(15));
  assert.equal(sweepStaleCarts(t.app.ctx), 0);
  assert.equal((await t.issues()).unpaid[0].reason, 'waiting');
  t.db.prepare('UPDATE transactions SET pos_fetched_at = ?, pos_seen_at = ?').run(ago(31), ago(31)); // lần quét đầu cũng là lần gần nhất
  assert.equal(sweepStaleCarts(t.app.ctx), 1);
  assert.equal((await t.issues()).unpaid[0].reason, 'expired');
  // khách tạo mã mới và trả tiền: hết việc
  await t.lock(c, 'Q7-FETCH235'); await t.paid('Q7-FETCH235', b.total, 'P1');
  assert.equal((await t.issues()).counts.unpaid, 0);
  // hết hạn mà chưa quét ở quầy: chỉ đếm
  const c2 = await t.cart([['MI01', 1]]); await t.lock(c2, 'Q7-NOBODY23');
  t.db.prepare('UPDATE scan_sessions SET last_activity = ? WHERE id = ?').run(ago(31), c2.id); sweepStaleCarts(t.app.ctx);
  const i = await t.issues(); assert.equal(i.expired, 1); assert.equal(i.counts.unpaid, 0);
  await t.app.close();
});

test('thu thấp hơn tạm tính từ 30% và từ 50.000đ thì cảnh báo; hàng cân thu cao hơn tạm tính không bị coi là lệch', async () => {
  const t = await setup();
  const mk = async (ref, total, amount) => {
    const c = await t.cart([['SUA01', 1]]); const b = await t.lock(c, ref);
    t.db.prepare('UPDATE transactions SET total = ? WHERE id = ?').run(total, b.id);
    assert.equal((await t.paid(ref, amount, `D-${ref}`)).status, 200);
    return b.id;
  };
  await mk('Q7-LOWAAAA2', 280000, 1000);
  await mk('Q7-LOWBBBB2', 200000, 140000); // đúng 30%, chênh 60.000
  await mk('Q7-LOWCCCC2', 200000, 141000); // dưới 30%
  await mk('Q7-LOWDDDD2', 100000, 60000); // 40% nhưng chênh 40.000
  const w = await mk('Q7-WEIGH234', 0, 45000);
  t.db.prepare('UPDATE transactions SET items_json = ? WHERE id = ?').run(JSON.stringify([{ sku: 'R1', barcode: 'R1', name: 'Rau', price: 0, qty: 1, weighed: true, kgPrice: 30000 }]), w);
  assert.deepEqual((await t.issues()).low.map((x) => x.code).sort(), ['Q7-LOWAAAA2', 'Q7-LOWBBBB2']);
  const orders = async (q = '') => (await call(t.app, 'GET', `/api/a/pos/orders?storeId=Q7${q}`, { token: t.admin })).body.orders;
  assert.equal((await orders()).find((o) => o.code === 'Q7-WEIGH234').differs, false);
  assert.equal((await orders('&differs=1')).length, 4);
  await t.app.close();
});

test('đổi Mã điểm khi còn giỏ đang chờ: mã cũ của giỏ và mã mới của cửa hàng đều dùng được, mã lạ bị từ chối', async () => {
  const t = await setup();
  const b = await t.lock(await t.cart([['SUA01', 1]]), 'Q7-POINT234');
  await t.lock(await t.cart([['MI01', 1]]), 'Q7-POINT235');
  assert.equal((await call(t.app, 'PUT', '/api/a/stores/Q7', { token: t.admin, body: { posCode: 'SP-MOI' } })).status, 200);
  assert.equal((await t.get('Q7-POINT234')).body.pointCode, 'SP-Q7');
  assert.equal((await t.get('Q7-POINT234', 'SP-MOI')).body.pointCode, 'SP-MOI');
  assert.equal((await t.get('Q7-POINT234', 'SP-LA')).body.error, 'POINT_MISMATCH');
  assert.equal((await t.paid('Q7-POINT234', b.total, 'P1')).status, 200);
  assert.equal((await t.paid('Q7-POINT235', 5000, 'P2', { pointCode: 'SP-MOI' })).status, 200);
  await t.lock(await t.cart([['MI01', 1]]), 'Q7-POINT236'); // giỏ tạo sau khi đổi: chỉ nhận mã mới
  assert.equal((await t.get('Q7-POINT236')).body.error, 'POINT_MISMATCH');
  await t.app.close();
});

test('hai mã cũ lần lượt được báo thu muộn: phần vừa trả ra khỏi giỏ mới; vẫn thu trùng thì cảnh báo cả chuỗi giỏ', async () => {
  const t = await setup();
  const c = await t.cart([['SUA01', 1]]);
  const b1 = await t.lock(c, 'Q7-CHAIN234');
  await call(t.app, 'POST', `/api/c/sessions/${c.id}/unlock`, { device: c.device });
  await t.scan(c, 'MI01', 1);
  const b2 = await t.lock(c, 'Q7-CHAIN235');
  await t.paid('Q7-CHAIN234', b1.total, 'P1');
  const id = (await call(t.app, 'POST', '/api/c/sessions', { device: c.device, body: { storeId: 'Q7' } })).body.session.id;
  const n = { id, device: c.device };
  await t.scan(n, 'MI01', 1); // khách lấy thêm một ly nữa: ly này chưa trả
  const b3 = await t.lock(n, 'Q7-CHAIN236');
  const g = await t.get('Q7-CHAIN235'); assert.equal(g.body.status, 'cancelled'); assert.equal('reason' in g.body, false); // lý do nội bộ không lộ ra API
  assert.equal((await t.paid('Q7-CHAIN235', b2.total, 'P2')).status, 200);
  const v = await t.view(n);
  assert.deepEqual(v.items.map((i) => [i.sku, i.qty]), [['MI01', 1]]); assert.equal(v.status, 'active'); assert.equal(v.releasedReason, 'prior_paid');
  assert.deepEqual((await t.issues()).double.map((x) => x.code), ['Q7-CHAIN235']);
  // máy tính tiền đã lấy mã thứ ba trước đó và vẫn thu: ly mì đầu bị thu hai lần
  await t.paid('Q7-CHAIN236', b3.total, 'P3');
  const d = (await t.issues()).double.find((x) => x.code === 'Q7-CHAIN236');
  assert.equal(d.otherCode, 'Q7-CHAIN235');
  await t.app.close();
});

test('đánh dấu xử lý từng loại việc riêng; khóa API hết hạn vẫn lưu lần báo thanh toán; giỏ đã thu theo đơn khác thì ghi rõ', async () => {
  const t = await setup();
  const c = await t.cart([['SUA01', 1]]);
  const b = await t.lock(c, 'Q7-BOTH2345');
  t.db.prepare('UPDATE transactions SET total = 200000 WHERE id = ?').run(b.id);
  await call(t.app, 'POST', `/api/c/sessions/${c.id}/unlock`, { device: c.device });
  await t.lock(c, 'Q7-BOTH2346');
  await t.paid('Q7-BOTH2346', 1000, 'P2'); await t.paid('Q7-BOTH2345', 1000, 'P1');
  let i = await t.issues(); assert.deepEqual([i.counts.low, i.counts.double], [1, 1]);
  const ack = (kind) => call(t.app, 'POST', '/api/a/pos/issues/resolve', { token: t.admin, body: { kind, id: b.id, note: 'ok' } });
  await ack('low'); i = await t.issues(); assert.deepEqual([i.counts.low, i.counts.double], [0, 1]);
  await ack('double'); i = await t.issues(); assert.deepEqual([i.counts.low, i.counts.double], [0, 0]);
  // từ chối dưới mã đơn này, thu được dưới mã đơn khác
  const b2 = await t.lock(await t.cart([['MI01', 1]]), 'Q7-OTHER234');
  await t.paid('Q7-OTHER234', 0, 'P7'); await t.paid('Q7-OTHER234', b2.total, 'P8');
  assert.equal((await t.issues()).rejects[0].paidRef, 'P8');
  // khóa hết hạn: 401 như cũ nhưng quản lý thấy; khóa bịa thì không lưu
  await t.lock(await t.cart([['MI01', 1]]), 'Q7-KEY23456');
  t.db.prepare("UPDATE integration_keys SET expires_at = '2020-01-01T00:00:00.000Z'").run();
  assert.equal((await t.paid('Q7-KEY23456', 5000, 'P9')).status, 401);
  assert.equal((await call(t.app, 'POST', '/api/pos/v1/baskets/Q7-KEY23456/paid', { token: 'bia', body: { posOrderRef: 'X' } })).status, 401);
  i = await t.issues(); assert.equal(i.rejects.filter((x) => x.error === 'BAD_API_KEY').length, 1); assert.equal(i.rejects.find((x) => x.error === 'BAD_API_KEY').storeId, 'Q7');
  await t.app.close();
});
