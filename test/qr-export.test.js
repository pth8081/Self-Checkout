import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, adminLogin } from './helpers.js';
import { setSetting } from '../server/db.js';

const get = (app, url, token) => app.inject({ method: 'GET', url, headers: token ? { authorization: `Bearer ${token}` } : {} });
const pages = (buf) => (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;

test('xuất PDF mã QR chi nhánh: hai bố cục, chọn chi nhánh, tên file có ngày, quyền theo chi nhánh', async () => {
  const app = await makeApp({ basket: true });
  const admin = (await adminLogin(app)).body.token;
  const n = app.ctx.db.prepare('SELECT COUNT(*) n FROM stores').get().n;
  assert.ok(n >= 2);
  const a = await get(app, '/api/a/stores/qr.pdf?layout=page', admin);
  assert.equal(a.statusCode, 200); assert.equal(a.headers['content-type'], 'application/pdf');
  assert.ok(a.rawPayload.subarray(0, 5).toString() === '%PDF-');
  assert.match(a.headers['content-disposition'], /filename="ma-qr-code-\d{4}-\d{2}-\d{2}\.pdf"/);
  assert.equal(pages(a.rawPayload), n); // mỗi chi nhánh một trang
  const g = await get(app, '/api/a/stores/qr.pdf?layout=grid', admin);
  assert.equal(pages(g.rawPayload), Math.ceil(n / 6)); // 6 mã mỗi trang
  const one = await get(app, '/api/a/stores/qr.pdf?layout=page&ids=q7', admin);
  assert.equal(pages(one.rawPayload), 1); assert.match(one.headers['content-disposition'], /ma-qr-code-Q7-\d{4}/);
  assert.equal((await get(app, '/api/a/stores/qr.pdf?ids=KHONGCO', admin)).statusCode, 404);
  assert.equal((await get(app, '/api/a/stores/qr.pdf')).statusCode, 401); // cần đăng nhập
  const q7 = (await adminLogin(app, 'QT0007')).body.token; // quản trị chi nhánh Q7
  const mine = await get(app, '/api/a/stores/qr.pdf?ids=Q1,Q7,TD', q7);
  assert.equal(pages(mine.rawPayload), 1); // chỉ chi nhánh của mình, dù yêu cầu nhiều chi nhánh
  assert.equal((await get(app, '/api/a/stores/qr.pdf?ids=Q1', q7)).statusCode, 404);
  await app.close();
});

test('tổng quan chuỗi: chi nhánh giỏ QR không bị báo "đồng bộ chậm"; chi nhánh luồng cũ vẫn báo; trạng thái API giá', async () => {
  const app = await makeApp({ basket: true });
  const admin = (await adminLogin(app)).body.token;
  const db = app.ctx.db;
  db.prepare("UPDATE store_config SET checkout_mode = 'classic' WHERE store_id = 'TD'").run(); // TD luồng cũ, Q7 giỏ QR
  db.prepare("UPDATE product_cache SET synced_at = '2020-01-01T00:00:00.000Z'").run();
  db.prepare("UPDATE stores SET enabled = 1").run();
  const ov = async () => (await app.inject({ method: 'GET', url: '/api/a/overview', headers: { authorization: `Bearer ${admin}` } })).json().alerts;
  let al = await ov();
  assert.ok(al.stalePos.some((x) => x.id === 'TD'), 'luồng cũ vẫn cảnh báo');
  assert.ok(!al.stalePos.some((x) => x.id === 'Q7'), 'giỏ QR không cảnh báo');
  assert.equal(al.priceApi.enabled, false); // chưa bật API giá
  setSetting(db, 'price_api', { enabled: true, url: 'https://api.example/x', keyEnc: 'x' });
  al = await ov();
  assert.equal(al.priceApi.enabled, true); assert.equal(al.priceApi.okAt, null); assert.equal(al.priceApi.error, null); // chưa có lần tra nào
  app.ctx.priceOkAt = new Date(Date.now() - 3 * 60_000).toISOString();
  al = await ov();
  assert.equal(al.priceApi.okMinutesAgo, 3); assert.equal(al.priceApi.error, null);
  app.ctx.priceError = { at: new Date().toISOString(), code: 'AUTH', message: 'API giá từ chối khóa (HTTP 401)' };
  al = await ov();
  assert.equal(al.priceApi.error.code, 'AUTH'); // lỗi mới hơn lần thành công: báo lỗi
  app.ctx.priceOkAt = new Date(Date.now() + 1000).toISOString();
  assert.equal((await ov()).priceApi.error, null); // thành công mới hơn: hết báo lỗi
  const integ = (await app.inject({ method: 'GET', url: '/api/a/integrations', headers: { authorization: `Bearer ${admin}` } })).json();
  const q7 = integ.pos.stores.find((s) => s.id === 'Q7'); const td = integ.pos.stores.find((s) => s.id === 'TD');
  assert.equal(q7.basket, true); assert.equal(q7.stale, false); assert.equal(td.basket, false); assert.equal(td.stale, true);
  await app.close();
});
