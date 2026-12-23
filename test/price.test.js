import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { makeApp, call, adminLogin, barcodeOf } from './helpers.js';
import { clearPriceMemory } from '../server/services/price-api.js';
import { isKgUnit } from '../server/services/pricing.js';
import { extraOf, cartDiffOf, diffLines, posCount } from '../server/services/bill.js';

const POS = '/api/pos/v1';
const pos = (app, key, method, path, body) => call(app, method, POS + path, { token: key, body });

/** Máy chủ giá giả của đối tác: nhớ các lần gọi và trả theo bảng `table` (mã vạch -> dữ liệu), `mode` điều khiển lỗi. */
async function partner(table) {
  const calls = [];
  const st = { mode: 'ok', calls };
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    calls.push({ maVach: u.searchParams.get('maVach'), maHang: u.searchParams.get('maHang'), maDiem: u.searchParams.get('maDiem'), key: req.headers['x-api-key'] });
    if (st.mode === 'down') { res.writeHead(500); return res.end('{}'); }
    if (st.mode === 'slow') return; // không trả lời: để hết thời gian chờ
    if (st.mode === 'auth') { res.writeHead(401); return res.end('{}'); }
    const row = table[u.searchParams.get('maVach')] || (st.byMaHang && Object.values(table).find((r) => r.maHang === u.searchParams.get('maHang')));
    if (!row) { res.writeHead(404); return res.end('{"error":"NOT_FOUND"}'); }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ reportId: 'gia-ban', ...row }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  srv.unref();
  st.url = `http://127.0.0.1:${srv.address().port}/api/v1/reports/gia-ban/run`;
  st.close = () => { srv.closeAllConnections?.(); return new Promise((r) => srv.close(r)); };
  return st;
}

const MILK = { maHang: '2003330491', tenHang: 'Sữa tươi TH True Milk 1L', maVach: '8934696001589', giaThuong: 24000, giaKhuyenMai: 21500, coKhuyenMai: true, capNhatLuc: '2026-11-10T09:00:18.000Z' };
const NOODLE = { maHang: '2003330500', tenHang: 'Mì hảo hảo', maVach: '8934563138165', giaThuong: 4500, giaKhuyenMai: null, coKhuyenMai: false, capNhatLuc: '2026-11-10T09:00:18.000Z' };

async function setup(table, extra = {}) {
  clearPriceMemory();
  const app = await makeApp({ basket: true });
  const admin = (await adminLogin(app)).body.token;
  const p = await partner(table);
  const put = await call(app, 'PUT', '/api/a/integrations/price-api', { token: admin, body: { url: p.url, key: 'khoa-thu', enabled: true, timeoutSec: 1, cacheMin: 5, ...extra } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const s = await call(app, 'POST', '/api/c/sessions', { body: { storeId: 'Q7' } });
  return { app, admin, p, sid: s.body.session.id };
}
const scan = (app, sid, barcode, id = 'o' + Math.random().toString(36).slice(2)) =>
  call(app, 'POST', `/api/c/sessions/${sid}/ops`, { body: { ops: [{ id, type: 'scan', barcode }] } });

test('cấu hình API giá: chỉ https (trừ máy nội bộ), phải có khóa mới bật được, khóa không lộ ra', async () => {
  const app = await makeApp({ basket: true });
  const admin = (await adminLogin(app)).body.token;
  const put = (body, token = admin) => call(app, 'PUT', '/api/a/integrations/price-api', { token, body });
  assert.equal((await put({ url: 'http://api.hcrc.vn/x' })).body.error, 'BAD_PRICE_API');
  assert.equal((await put({ url: 'https://api.hcrc.vn/x?maVach=1' })).body.error, 'BAD_PRICE_API');
  assert.equal((await put({ enabled: true })).body.error, 'BAD_PRICE_API'); // chưa có địa chỉ và khóa
  assert.equal((await put({ url: 'https://api.hcrc.vn/api/v1/reports/gia-ban/run', key: 'bi-mat-123', enabled: true })).status, 200);
  const g = await call(app, 'GET', '/api/a/integrations/price-api', { token: admin });
  assert.equal(g.body.config.hasKey, true); assert.ok(!JSON.stringify(g.body).includes('bi-mat-123'));
  assert.equal((await put({ url: 'https://api.hcrc.vn/api/v1/reports/gia-ban/run' })).body.config.hasKey, true); // bỏ trống khóa thì giữ khóa cũ
  const q7 = (await adminLogin(app, 'QT0007')).body.token;
  assert.equal((await put({ enabled: false }, q7)).status, 403);
  await app.close();
});

test('quét mã vạch chưa có trong bộ nhớ: tra API giá theo maVach và maDiem, giá khuyến mại hiện kèm giá gốc, lần sau dùng giá đã lưu', async () => {
  const { app, p, sid } = await setup({ [MILK.maVach]: MILK, [NOODLE.maVach]: NOODLE });
  const r = await scan(app, sid, MILK.maVach);
  const it = r.body.results[0];
  assert.equal(it.ok, true, JSON.stringify(it));
  assert.equal(it.item.name, MILK.tenHang); assert.equal(it.item.price, 21500); assert.equal(it.item.listPrice, 24000); assert.equal(it.item.noPrice, false);
  assert.deepEqual(p.calls.map((c) => [c.maVach, c.maDiem, c.key]), [[MILK.maVach, 'SP-Q7', 'khoa-thu']]);
  await scan(app, sid, MILK.maVach); // lần hai: giá còn mới, không gọi lại
  assert.equal(p.calls.length, 1);
  const v = (await call(app, 'GET', `/api/c/sessions/${sid}`)).body.session;
  assert.equal(v.items[0].qty, 2); assert.equal(v.total, 43000);
  // hàng không khuyến mại: giá thường, không có giá gạch
  const n = (await scan(app, sid, NOODLE.maVach)).body.results[0].item;
  assert.equal(n.price, 4500); assert.equal(n.listPrice, null);
  await app.close(); await p.close();
});

test('API giá báo 404: mặt hàng vẫn vào giỏ ở dạng "chưa có giá", không tính vào tạm tính, ghi vào Mã không tìm thấy; Dsmart POS nhận mã vạch và số lượng', async () => {
  const { app, admin, p, sid } = await setup({ [MILK.maVach]: MILK });
  await scan(app, sid, MILK.maVach);
  const lonely = '8930000000008'; // hợp lệ về chữ số kiểm tra? dùng mã bất kỳ đã qua kiểm tra
  const ean = (await import('../server/services/barcode.js')).ean13('893000000000');
  const r = (await scan(app, sid, ean)).body.results[0];
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.item.noPrice, true); assert.equal(r.item.price, 0);
  const v = (await call(app, 'GET', `/api/c/sessions/${sid}`)).body.session;
  assert.equal(v.items.length, 2); assert.equal(v.total, 21500); // hàng chưa có giá không cộng tiền
  assert.ok(app.ctx.db.prepare('SELECT 1 FROM unknown_barcodes WHERE barcode = ?').get(ean));
  void lonely;
  // khóa giỏ và Dsmart POS lấy hàng
  const key = (await call(app, 'POST', '/api/a/pos/keys', { token: admin, body: { name: 'POS' } })).body.key;
  const tx = (await call(app, 'POST', `/api/c/sessions/${sid}/basket`, { body: { ref: 'Q7-PRICE2345' } })).body.transaction;
  const g = await pos(app, key, 'GET', `/baskets/Q7-PRICE2345?pointCode=SP-Q7`);
  assert.equal(g.status, 200, JSON.stringify(g.body));
  const np = g.body.items.find((i) => i.barcode === ean);
  assert.equal(np.qty, 1); assert.equal(np.unitPrice, null); assert.equal(np.name, null);
  assert.equal(g.body.items.find((i) => i.barcode === MILK.maVach).unitPrice, 21500);
  assert.equal(tx.total, 21500);
  await app.close(); await p.close();
});

test('API giá lỗi hoặc quá chậm: dùng giá đã lưu nếu có, chưa có thì "chưa có giá"; khóa sai báo cho quản trị', async () => {
  const { app, admin, p, sid } = await setup({ [MILK.maVach]: MILK, [NOODLE.maVach]: NOODLE }, { cacheMin: 1 });
  await scan(app, sid, MILK.maVach);
  p.mode = 'down';
  // giá cũ đã lưu quá hạn: API lỗi thì vẫn dùng giá đã lưu
  app.ctx.db.prepare(`UPDATE product_cache SET synced_at = ?`).run(new Date(Date.now() - 10 * 60_000).toISOString());
  const a = (await scan(app, sid, MILK.maVach)).body.results[0];
  assert.equal(a.ok, true); assert.equal(a.item.price, 21500); assert.equal(a.item.noPrice, false);
  // chưa có giá nào đã lưu: chưa có giá
  const b = (await scan(app, sid, NOODLE.maVach)).body.results[0];
  assert.equal(b.item.noPrice, true);
  // hết thời gian chờ (1 giây)
  clearPriceMemory(); p.mode = 'slow';
  const t0 = Date.now();
  const c = (await scan(app, sid, NOODLE.maVach, 'slow1')).body.results[0];
  assert.equal(c.ok, true); assert.ok(Date.now() - t0 < 3000);
  assert.equal(c.item.noPrice, true);
  // khóa sai
  clearPriceMemory(); p.mode = 'auth';
  await scan(app, sid, NOODLE.maVach, 'auth1');
  const g = await call(app, 'GET', '/api/a/integrations/price-api', { token: admin });
  assert.equal(g.body.lastError.code, 'AUTH');
  await app.close(); await p.close();
});

test('kiểm tra thử trong trang Tích hợp: tra giá theo chi nhánh và mã vạch, không cần quét', async () => {
  const { app, admin, p } = await setup({ [MILK.maVach]: MILK });
  const ok = await call(app, 'POST', '/api/a/integrations/price-api/test', { token: admin, body: { storeId: 'Q7', barcode: MILK.maVach } });
  assert.equal(ok.status, 200); assert.equal(ok.body.status, 'ok'); assert.equal(ok.body.row.price, 21500); assert.equal(ok.body.maDiem, 'SP-Q7');
  const nf = await call(app, 'POST', '/api/a/integrations/price-api/test', { token: admin, body: { storeId: 'Q7', barcode: '1234567890128' } });
  assert.equal(nf.body.status, 'notfound');
  await app.close(); await p.close();
});

test('nhập file mã điểm: xem trước, ghép chi nhánh theo mã hoặc tên, báo dòng lỗi, lưu danh sách và chặn mã điểm ngoài danh sách', async () => {
  const app = await makeApp({ basket: true });
  const admin = (await adminLogin(app)).body.token;
  const stores = app.ctx.db.prepare('SELECT id, name FROM stores ORDER BY id').all();
  const [s1, s2] = stores;
  const csv = ['maDiem;maChiNhanh;tenDiem',
    `001;${s1.id};Điểm 1`,
    `002;;${s2.name.toUpperCase()}`,   // ghép theo tên, không phân biệt hoa thường
    '003;KHONGCO;Điểm lạ',             // chưa ghép được chi nhánh
    '001;' + s2.id + ';Trùng',          // mã điểm lặp
    'bad code!;' + s1.id + ';x'].join('\n');
  const pv = await call(app, 'POST', '/api/a/pos-points/preview', { token: admin, body: { text: csv } });
  assert.equal(pv.status, 200, JSON.stringify(pv.body));
  const by = Object.fromEntries(pv.body.rows.map((r) => [r.line, r.status]));
  assert.deepEqual(by, { 2: 'ok', 3: 'ok', 4: 'nomatch', 5: 'dup', 6: 'bad' });
  assert.equal(pv.body.rows[1].storeId, s2.id);
  // xem trước không đổi gì
  assert.equal(app.ctx.db.prepare('SELECT pos_code FROM stores WHERE id = ?').get(s1.id).pos_code, 'SP-' + s1.id);
  const ap = await call(app, 'POST', '/api/a/pos-points/apply', { token: admin, body: { text: csv } });
  assert.equal(ap.status, 200); assert.equal(ap.body.assigned, 2); assert.equal(ap.body.saved, 3);
  assert.equal(app.ctx.db.prepare('SELECT pos_code FROM stores WHERE id = ?').get(s1.id).pos_code, '001');
  assert.equal(app.ctx.db.prepare('SELECT pos_code FROM stores WHERE id = ?').get(s2.id).pos_code, '002');
  const list = (await call(app, 'GET', '/api/a/pos-points', { token: admin })).body;
  assert.equal(list.total, 3); assert.equal(list.matched, 2);
  // chạy lại: không còn gì đổi
  const again = await call(app, 'POST', '/api/a/pos-points/preview', { token: admin, body: { text: csv } });
  assert.equal(again.body.summary.same, 2);
  // đã có danh sách thì mã điểm nhập tay phải nằm trong danh sách
  assert.equal((await call(app, 'PUT', `/api/a/stores/${s1.id}`, { token: admin, body: { posCode: 'XYZ-999' } })).body.error, 'POS_CODE_NOT_IN_LIST');
  assert.equal((await call(app, 'PUT', `/api/a/stores/${s1.id}`, { token: admin, body: { posCode: '003' } })).status, 200);
  // file không có cột mã điểm, và chỉ quản trị chuỗi dùng được
  assert.equal((await call(app, 'POST', '/api/a/pos-points/preview', { token: admin, body: { text: 'ten,dia chi\nA,B' } })).body.error, 'BAD_FILE');
  const q7 = (await adminLogin(app, 'QT0007')).body.token;
  assert.equal((await call(app, 'POST', '/api/a/pos-points/preview', { token: q7, body: { text: csv } })).status, 403);
  await app.close();
});

test('mã quét được là mã hàng nội bộ (maHang): thử maVach trước, không thấy thì thử maHang; giỏ có giá và dùng được lần sau', async () => {
  const { app, p, sid } = await setup({ [MILK.maVach]: MILK });
  p.byMaHang = true; // đối tác chỉ nhận ra mã nội bộ qua tham số maHang
  const r = await scan(app, sid, MILK.maHang); // 2003330491: mã hàng, không phải mã vạch
  const it = r.body.results[0];
  assert.equal(it.ok, true, JSON.stringify(it));
  assert.equal(it.item.price, 21500); assert.equal(it.item.noPrice, false); assert.equal(it.item.sku, MILK.maHang);
  assert.deepEqual(p.calls.map((c) => [c.maVach, c.maHang]), [[MILK.maHang, null], [null, MILK.maHang]]);
  await scan(app, sid, MILK.maHang); // lần hai: tra theo sku trong bộ nhớ giá, không gọi lại API
  assert.equal(p.calls.length, 2);
  const v = (await call(app, 'GET', `/api/c/sessions/${sid}`)).body.session;
  assert.equal(v.items.length, 1); assert.equal(v.items[0].qty, 2);
  await app.close();
});

test('đối tác trả đủ maHang, maVach, dsMaVach: quét mã hàng, mã vạch chính hay mã vạch phụ đều ra đúng giá và chung một dòng giỏ', async () => {
  const NM = { maHang: '2003294173', tenHang: 'Thanh Hà - Nước mắm Phú Quốc 40N 520ml T12', maVach: '8934851503897', dsMaVach: ['8934851503897', '8934851503903'], giaThuong: 163000, giaKhuyenMai: null, coKhuyenMai: false, capNhatLuc: '2026-11-14T00:00:00Z' };
  const { app, p, sid } = await setup({ [NM.maVach]: NM, [NM.dsMaVach[1]]: NM });
  p.byMaHang = true;
  const a = (await scan(app, sid, NM.maHang)).body.results[0]; // mã hàng nội bộ: maVach không thấy thì thử maHang
  assert.equal(a.ok, true, JSON.stringify(a)); assert.equal(a.item.price, 163000); assert.equal(a.item.noPrice, false); assert.equal(a.item.sku, NM.maHang);
  const b = (await scan(app, sid, NM.maVach)).body.results[0]; // mã vạch chính: đã có giá, không gọi lại
  assert.equal(b.ok, true); assert.equal(b.item.qty, 2);
  const c = (await scan(app, sid, NM.dsMaVach[1])).body.results[0]; // mã vạch phụ
  assert.equal(c.ok, true, JSON.stringify(c)); assert.equal(c.item.price, 163000); assert.equal(c.item.sku, NM.maHang);
  const v = (await call(app, 'GET', `/api/c/sessions/${sid}`)).body.session;
  assert.equal(v.items.length, 1); assert.equal(v.items[0].qty, 3);
  await app.close();
});

test('API giá 1.4: lấy giaApDung; coKhuyenMai là số 1/0; thiếu giaApDung thì tự chọn theo coKhuyenMai', async () => {
  const row = (maVach, x) => ({ maHang: `SKU${maVach}`, tenHang: `Hàng ${maVach}`, maVach, dsMaVach: [maVach], giaThuong: 79000, giaKhuyenMai: null, capNhatLuc: '2026-12-10T00:00:00Z', ...x });
  const cases = [
    ['8934563138165', { giaKhuyenMai: 73500, coKhuyenMai: 1, giaApDung: 73500 }, 73500, 79000], // đúng mẫu tài liệu 1.4
    ['8934696001589', { coKhuyenMai: 0, giaApDung: 79000 }, 79000, null],
    ['8934851503897', { giaKhuyenMai: 73500, coKhuyenMai: 1 }, 73500, 79000], // thiếu giaApDung
    ['8934851503903', { giaKhuyenMai: 73500, coKhuyenMai: 0 }, 79000, null], // khuyến mại không hiệu lực
    ['8934696001596', { giaKhuyenMai: 73500, coKhuyenMai: 1, giaApDung: 0 }, 73500, 79000], // giaApDung không hợp lệ thì bỏ qua
  ];
  const { app, p, sid } = await setup(Object.fromEntries(cases.map(([c, x]) => [c, row(c, x)])));
  for (const [code, , price, listPrice] of cases) {
    const it = (await scan(app, sid, code)).body.results[0];
    assert.equal(it.ok, true, JSON.stringify(it));
    assert.deepEqual([it.item.price, it.item.listPrice], [price, listPrice], code);
  }
  await app.close(); await p.close();
});

test('bật API giá: danh mục nhập sẵn không ghi đè giá khuyến mại (đồng bộ, bấm Thanh toán); quét lại thì cập nhật giá mới', async () => {
  const row = { ...MILK, giaKhuyenMai: null, coKhuyenMai: 0, giaApDung: 24000 };
  const { app, admin, p, sid } = await setup({ [MILK.maVach]: row });
  const { db, pos: adapter } = app.ctx;
  db.prepare(`INSERT INTO pos_products(store_id,sku,barcode,name,price,stock,unit,active,age_restricted,promo_min_qty,promo_off,updated_at) VALUES('Q7',?,?,?,24000,10,'',1,0,0,0,'2026-12-01')`).run(MILK.maHang, MILK.maVach, MILK.tenHang);
  assert.equal((await scan(app, sid, MILK.maVach)).body.results[0].item.price, 24000);
  // khuyến mại bắt đầu, giá đã lưu hết hạn: quét lại thì cả dòng theo giá mới
  Object.assign(row, { giaKhuyenMai: 21500, coKhuyenMai: 1, giaApDung: 21500 });
  db.prepare('UPDATE product_cache SET synced_at = ?').run(new Date(Date.now() - 10 * 60_000).toISOString());
  const it = (await scan(app, sid, MILK.maVach)).body.results[0].item;
  assert.deepEqual([it.price, it.listPrice, it.qty, it.lineTotal], [21500, 24000, 2, 43000]);
  adapter.sync('Q7');
  assert.equal(db.prepare('SELECT price FROM product_cache WHERE store_id = ? AND sku = ?').get('Q7', MILK.maHang).price, 21500);
  const key = (await call(app, 'POST', '/api/a/pos/keys', { token: admin, body: { name: 'POS' } })).body.key;
  const tx = (await call(app, 'POST', `/api/c/sessions/${sid}/basket`, { body: { ref: 'Q7-PROMO2345' } })).body.transaction;
  assert.equal(tx.total, 43000);
  const g = await pos(app, key, 'GET', '/baskets/Q7-PROMO2345?pointCode=SP-Q7');
  assert.equal(g.body.items[0].unitPrice, 21500);
  await app.close(); await p.close();
});

test('cùng mã vạch nhưng danh mục cũ có sku khác: vẫn lấy giá vừa tra từ API; tắt API giá thì không còn nhãn khuyến mại cũ', async () => {
  const { app, admin, p, sid } = await setup({ [MILK.maVach]: { ...MILK, coKhuyenMai: 1, giaApDung: 21500 } });
  const { db, pos: adapter } = app.ctx;
  const old = new Date(Date.now() - 3600_000).toISOString();
  db.prepare(`INSERT INTO product_cache(store_id,sku,barcode,name,price,stock,unit,active,age_restricted,promo_min_qty,promo_off,synced_at) VALUES('Q7','CU-01',?,'Sữa cũ',24000,10,'',1,0,0,0,?)`).run(MILK.maVach, old);
  for (let i = 0; i < 2; i++) {
    const it = (await scan(app, sid, MILK.maVach)).body.results[0].item;
    assert.deepEqual([it.sku, it.price, it.listPrice], [MILK.maHang, 21500, 24000]);
  }
  assert.equal(p.calls.length, 1); // lần hai dùng giá vừa lưu
  assert.equal((await call(app, 'PUT', '/api/a/integrations/price-api', { token: admin, body: { enabled: false } })).status, 200);
  db.prepare(`INSERT INTO pos_products(store_id,sku,barcode,name,price,stock,unit,active,age_restricted,promo_min_qty,promo_off,updated_at) VALUES('Q7',?,?,?,20000,10,'',1,0,0,0,'2026-12-01')`).run(MILK.maHang, MILK.maVach, MILK.tenHang);
  adapter.sync('Q7');
  const off = (await scan(app, sid, MILK.maVach)).body.results[0].item;
  assert.deepEqual([off.price, off.listPrice], [20000, null]);
  await app.close(); await p.close();
});

test('bật API giá: nút đồng bộ báo đã bỏ qua; tắt thì đồng bộ như cũ', async () => {
  const { app, admin, p } = await setup({});
  const sync = () => call(app, 'POST', '/api/a/integrations/pos/sync', { token: admin, body: { storeId: 'Q7' } });
  assert.equal((await sync()).body.skipped, 'price_api');
  await call(app, 'PUT', '/api/a/integrations/price-api', { token: admin, body: { enabled: false } });
  const r = (await sync()).body;
  assert.equal(r.skipped, undefined); assert.equal(r.results[0].storeId, 'Q7');
  await app.close(); await p.close();
});

test('mặt hàng "chưa có giá": Dsmart POS gửi lại barcode (kèm sku riêng) thì bill không báo khác giỏ', async () => {
  const { app, admin, p, sid } = await setup({});
  const ean = (await import('../server/services/barcode.js')).ean13('893000000000');
  // sku riêng của Dsmart POS đã có trong bảng giá với mã vạch chính khác: vẫn phải ghép theo barcode của giỏ
  app.ctx.db.prepare(`INSERT INTO product_cache(store_id,sku,barcode,name,price,stock,unit,active,age_restricted,promo_min_qty,promo_off,synced_at) VALUES('Q7','SKU-DSMART-9','8934563138165','Hàng cân',30000,10,'',1,0,0,0,'2026-12-01T00:00:00Z')`).run();
  await scan(app, sid, ean);
  const key = (await call(app, 'POST', '/api/a/pos/keys', { token: admin, body: { name: 'POS' } })).body.key;
  await call(app, 'POST', `/api/c/sessions/${sid}/basket`, { body: { ref: 'Q7-NOPRICE234' } });
  const g = (await pos(app, key, 'GET', '/baskets/Q7-NOPRICE234?pointCode=SP-Q7')).body.items[0];
  assert.equal(g.sku, null);
  const paid = await pos(app, key, 'POST', '/baskets/Q7-NOPRICE234/paid', { pointCode: 'SP-Q7', posOrderRef: 'HD-NP-1', amount: 30000, method: 'cash', lines: [{ sku: 'SKU-DSMART-9', barcode: g.barcode, name: 'Hàng cân', qty: 1, lineTotal: 30000 }] });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  const t = app.ctx.db.prepare("SELECT extra_qty, less_qty FROM transactions WHERE cart_code = 'Q7-NOPRICE234'").get();
  assert.deepEqual([t.extra_qty, t.less_qty], [0, 0]);
  await app.close(); await p.close();
});

test('báo thanh toán sai dữ liệu (400) không khóa giỏ: khách vẫn sửa được, gửi lại đúng thì nhận', async () => {
  const { app, admin, p, sid } = await setup({ [MILK.maVach]: MILK });
  await scan(app, sid, MILK.maVach);
  const key = (await call(app, 'POST', '/api/a/pos/keys', { token: admin, body: { name: 'POS' } })).body.key;
  await call(app, 'POST', `/api/c/sessions/${sid}/basket`, { body: { ref: 'Q7-BADPAY234' } });
  const pay = (x) => pos(app, key, 'POST', '/baskets/Q7-BADPAY234/paid', { pointCode: 'SP-Q7', posOrderRef: 'HD-BP-1', amount: 21500, method: 'cash', ...x });
  const row = () => app.ctx.db.prepare("SELECT status, pos_status, pos_order_ref FROM transactions WHERE cart_code = 'Q7-BADPAY234'").get();
  const before = { ...row() };
  for (const x of [{ method: 'la' }, { amount: 1.5 }, { lines: [] }]) { assert.equal((await pay(x)).status, 400); assert.deepEqual({ ...row() }, before); }
  assert.equal((await call(app, 'POST', `/api/c/sessions/${sid}/unlock`)).status, 200); // "Tiếp tục mua sắm" không bị chặn
  assert.equal((await pay({})).status, 200); // tiền đã thu theo mã cũ vẫn ghi nhận
  assert.equal(row().status, 'paid');
  await app.close(); await p.close();
});

// ---- Đơn vị tính và hàng cân ký (API giá 1.5) ----
const PORK = { maHang: '2009990001', tenHang: 'Thịt ba chỉ', maVach: '8934851503897', giaThuong: 160000, giaKhuyenMai: 140000, coKhuyenMai: 1, giaApDung: 140000, donViTinh: 'Kg' };
const BOX = { ...MILK, coKhuyenMai: 1, giaApDung: 21500, donViTinh: 'Hộp' };

test('đơn vị tính: hàng thường hiện đơn vị; hàng Kg vào giỏ nhưng không cộng vào tạm tính, giữ giá 1 kg', async () => {
  const { app, p, sid, admin } = await setup({ [BOX.maVach]: BOX, [PORK.maVach]: PORK });
  const box = (await scan(app, sid, BOX.maVach)).body.results[0].item;
  assert.deepEqual([box.unit, box.weighed, box.price], ['Hộp', false, 21500]);
  await scan(app, sid, PORK.maVach);
  const r = (await scan(app, sid, PORK.maVach)).body; const it = r.results[0].item;
  assert.deepEqual([it.unit, it.weighed, it.price, it.kgPrice, it.listPrice, it.lineTotal, it.qty, it.noPrice], ['Kg', true, 0, 140000, 160000, 0, 2, false]);
  assert.equal(r.session.total, 21500);
  const look = (await call(app, 'GET', `/api/c/products/lookup?storeId=Q7&barcode=${PORK.maVach}`)).body.product;
  assert.deepEqual([look.price, look.unit, look.weighed], [140000, 'Kg', true]);
  const t = (await call(app, 'POST', '/api/a/integrations/price-api/test', { token: admin, body: { storeId: 'Q7', barcode: PORK.maVach } })).body;
  assert.equal(t.row.unit, 'Kg');
  await app.close(); await p.close();
});

test('nhận diện đơn vị kg: chỉ đúng kg, không nhầm hàng đóng gói', () => {
  for (const u of ['Kg', 'KG', ' kg ', 'kg.', 'Kilogram', 'Ký']) assert.equal(isKgUnit(u), true, u);
  for (const u of ['', null, 'Hộp', '100g', '500g', 'Túi 1kg', '5kg']) assert.equal(isKgUnit(u), false, String(u));
});

test('hàng cân với Dsmart POS: giỏ gửi giá 1 kg; báo thanh toán số kg lẻ thì bill đúng và không báo khác giỏ', async () => {
  const { app, p, sid, admin } = await setup({ [BOX.maVach]: BOX, [PORK.maVach]: PORK });
  const key = (await call(app, 'POST', '/api/a/pos/keys', { token: admin, body: { name: 'POS' } })).body.key;
  const point = app.ctx.db.prepare("SELECT pos_code c FROM stores WHERE id='Q7'").get().c;
  await scan(app, sid, BOX.maVach); await scan(app, sid, PORK.maVach); await scan(app, sid, PORK.maVach);
  const lock = await call(app, 'POST', `/api/c/sessions/${sid}/basket`, { body: { ref: 'Q7-KGKG2345' } });
  assert.equal(lock.status, 200, JSON.stringify(lock.body)); assert.equal(lock.body.transaction.total, 21500);
  const g = (await pos(app, key, 'GET', `/baskets/Q7-KGKG2345?pointCode=${point}`)).body;
  const line = g.items.find((i) => i.sku === PORK.maHang);
  assert.deepEqual(line, { idx: 2, sku: PORK.maHang, barcode: PORK.maVach, name: PORK.tenHang, qty: 2, unitPrice: 140000, priced: true }); // cấu trúc không đổi
  const paid = await pos(app, key, 'POST', '/baskets/Q7-KGKG2345/paid', { pointCode: point, posOrderRef: 'KG-1', amount: 126500, method: 'cash', lines: [{ sku: BOX.maHang, qty: 1, lineTotal: 21500 }, { sku: PORK.maHang, qty: 0.75 }] });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  const tx = app.ctx.db.prepare("SELECT * FROM transactions WHERE cart_code='Q7-KGKG2345'").get();
  assert.deepEqual([tx.extra_qty, tx.extra_value, tx.less_qty], [0, 0, 0]);
  const bill = (await call(app, 'GET', `/api/c/transactions/${tx.id}/bill`)).body.bill;
  assert.equal(bill.lines[1].lineTotal, 105000); assert.equal(bill.adjustment, 0);
  assert.equal(cartDiffOf(tx).same, true);
  assert.equal((await call(app, 'GET', `/api/c/sessions/${sid}`)).body.session.transaction.posItemCount, 3);
  const back = (ref, qty) => pos(app, key, 'POST', '/baskets/Q7-KGKG2345/refund', { pointCode: point, posOrderRef: 'KG-1', refundRef: ref, amount: 10000, lines: [{ sku: PORK.maHang, qty, amount: 10000 }] });
  assert.equal((await back('R1', 0.55)).status, 200); assert.equal((await back('R2', 0.2)).status, 200); // 0,55 + 0,2 = 0,75
  assert.equal((await back('R3', 0.1)).status, 409);
  await app.close(); await p.close();
});

test('hàng cân: thu ngân thêm 0,75 kg ngoài giỏ thì số lượng thêm là số nguyên; bỏ hẳn hàng cân thì tính là bớt', () => {
  const cart = [{ barcode: 'A', name: 'A', qty: 2, weighed: true }];
  assert.deepEqual(extraOf(cart, [{ barcode: 'B', qty: 0.75, lineTotal: 7500 }]), { extraQty: 1, extraValue: 7500, lessQty: 2 });
  assert.deepEqual(extraOf(cart, [{ barcode: 'A', qty: 3.2, lineTotal: 9 }]), { extraQty: 0, extraValue: 0, lessQty: 0 });
  // nhãn cân "chưa có giá" (hoặc giỏ có trước bản 6.5): Dsmart POS báo số lẻ thì không coi là khác giỏ
  const label = [{ barcode: 'L', name: 'L', qty: 1, noPrice: true }];
  assert.deepEqual(extraOf(label, [{ barcode: 'L', qty: 0.75, lineTotal: 9 }]), { extraQty: 0, extraValue: 0, lessQty: 0 });
  assert.equal(diffLines(label, [{ barcode: 'L', qty: 0.75 }]).same, true);
  // số mặt hàng hiện cho khách: 1 hộp + 2 túi hàng cân = 3, dù Dsmart POS báo kg; hàng cân thêm tại quầy tính 1
  const mix = [{ barcode: 'H', qty: 1 }, ...cart];
  assert.equal(posCount(mix, [{ barcode: 'H', qty: 1 }, { barcode: 'A', qty: 1.1 }, { barcode: 'A', qty: 2.2 }]), 3);
  assert.equal(posCount(mix, [{ barcode: 'H', qty: 2 }, { barcode: 'Z', qty: 0.3 }]), 3);
  // hàng thường vẫn so số lượng như cũ
  assert.deepEqual(extraOf(mix, [{ barcode: 'H', qty: 3, lineTotal: 30 }, { barcode: 'A', qty: 1, lineTotal: 1 }]), { extraQty: 2, extraValue: 20, lessQty: 0 });
});

test('chi nhánh luồng cũ (BRG tự thu tiền): hàng Kg vẫn tính giá như trước để không thu thiếu', async () => {
  const { app, p, sid } = await setup({ [PORK.maVach]: PORK });
  app.ctx.db.prepare("UPDATE store_config SET checkout_mode='classic' WHERE store_id='Q7'").run();
  const it = (await scan(app, sid, PORK.maVach)).body.results[0].item;
  assert.deepEqual([it.weighed, it.price], [false, 140000]);
  await app.close(); await p.close();
});
