// Chạy store.js thật của app khách với máy chủ thật trong bộ nhớ: mặt hàng khách đã quét không được mất.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeApp, call, adminLogin, barcodeOf } from './helpers.js';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
globalThis.addEventListener = () => {}; globalThis.document = { addEventListener() {}, visibilityState: 'visible' };
const net = globalThis.__net = { up: true, app: null };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brg-store-'));
fs.writeFileSync(path.join(dir, 'lib.mjs'), `const net = globalThis.__net;
export const useState = (x) => [x, () => {}], useEffect = () => {}, toast = () => {};
export function createApi({ base, headers }) {
  const rq = async (method, p, payload) => {
    if (!net.up) throw Object.assign(new Error('net'), { status: 0 });
    const r = await net.app.inject({ method, url: base + p, payload, headers: headers() }); const d = JSON.parse(r.body);
    if (r.statusCode >= 400) throw Object.assign(new Error(d.message), { status: r.statusCode, code: d.error });
    return d;
  };
  return { get: (p) => rq('GET', p), post: (p, b = {}) => rq('POST', p, b) };
}`);
const src = fs.readFileSync(new URL('../public/c/store.js', import.meta.url), 'utf8').replace(/from '\/shared\/lib\.js'/, "from './lib.mjs'")
  .replace(/from '(\/[^']+)'/g, (_, p) => `from '${pathToFileURL(path.resolve('public' + p)).href}'`);
fs.writeFileSync(path.join(dir, 'store.mjs'), src);
const S = await import(pathToFileURL(path.join(dir, 'store.mjs')).href);

const app = net.app = await makeApp({ basket: true });
const admin = (await adminLogin(app)).body.token;
const key = (await call(app, 'POST', '/api/a/pos/keys', { token: admin, body: { name: 'POS' } })).body.key;
const paid = async (ref, amount, o) => assert.equal((await call(app, 'POST', `/api/pos/v1/baskets/${ref}/paid`, { token: key, body: { pointCode: 'SP-Q7', posOrderRef: o, amount, method: 'cash' } })).status, 200);
const bc = (sku) => barcodeOf(app, 'Q7', sku);
const items = () => S.getState().session.items.map((i) => [i.sku, i.qty]);
async function reopened() { // khách đã tạo mã rồi quay lại mua tiếp
  net.up = true;
  await S.openSession({ fresh: true }); S.setBasket(null);
  await S.scan(bc('SUA01')); S.makeBasket(); await S.syncBasket();
  const { ref, total } = S.getState().basket;
  await S.editBasket();
  return { ref, total };
}
S.setStoreCode('Q7'); await S.loadStore('Q7');
test.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('quét thêm sau khi mã cũ đã được thu: mặt hàng vào giỏ mới, giỏ cũ không còn trong giỏ', async () => {
  const b = await reopened();
  await paid(b.ref, b.total, 'C1');
  const r = await S.scan(bc('MI01'));
  assert.equal(r.ok, true); assert.deepEqual(items(), [['MI01', 1]]);
  assert.equal(S.getState().notice.code, b.ref);
  assert.equal((await S.scan(bc('MI01'))).ok, true); assert.deepEqual(items(), [['MI01', 2]]);
  S.makeBasket(); await S.syncBasket(); await S.refreshSession();
  const st = S.getState(); assert.equal(st.basket.synced, true); assert.equal(st.basket.count, 2); assert.equal(st.session.transaction.status, 'awaiting_counter');
});

test('quét lúc mất mạng, mã cũ được thu, rồi có mạng lại: không mất, kể cả khi đã bấm Thanh toán', async () => {
  for (const payFirst of [false, true]) {
    const b = await reopened();
    net.up = false; await S.scan(bc('MI01')); if (payFirst) { S.makeBasket(); await S.syncBasket(); }
    await paid(b.ref, b.total, `C2${payFirst}`); net.up = true;
    if (payFirst) await S.syncBasket(); else await S.flush();
    assert.deepEqual(items(), [['MI01', 1]]); assert.equal(S.getState().queue.length, 0);
    if (payFirst) { assert.equal(S.getState().basket.synced, true); assert.equal(S.getState().basket.count, 1); }
  }
});

test('đã quét thêm trên máy chủ và quét tiếp sau khi mã cũ được thu: giữ đủ cả hai', async () => {
  const b = await reopened();
  await S.scan(bc('MI01')); await paid(b.ref, b.total, 'C3');
  assert.equal((await S.scan(bc('SUA01'))).ok, true);
  assert.deepEqual(items().sort(), [['MI01', 1], ['SUA01', 1]]);
});

test('không quét thêm gì: mở giỏ hoặc bấm Thanh toán thì thấy đơn đã trả, không có mã mới, không báo lỗi', async () => {
  for (const press of [false, true]) {
    const b = await reopened(); await paid(b.ref, b.total, `C4${press}`);
    if (press) { S.makeBasket(); await S.syncBasket(); } else await S.refreshSession();
    const st = S.getState();
    assert.equal(st.basket.ref, b.ref); assert.equal(st.basket.synced, true); assert.ok(!st.basket.error); assert.equal(st.session.transaction.status, 'paid');
    assert.equal(await S.finishBasket(), false);
    S.setBasket(null);
  }
});

test('mất mạng đúng lúc chuyển giỏ: lần quét vẫn nằm trong hàng đợi', async () => {
  const b = await reopened(); await paid(b.ref, b.total, 'C5');
  net.up = false; const r = await S.scan(bc('MI01')); assert.equal(r.pending, true); assert.equal(S.getState().queue.length, 1);
  net.up = true; await S.flush(); assert.deepEqual(items(), [['MI01', 1]]);
});

test('mất mạng: quay lại sửa giỏ, quét thêm và bấm Thanh toán lại; có mạng thì mã mới gồm đủ mặt hàng', async () => {
  net.up = true; await S.openSession({ fresh: true }); S.setBasket(null);
  await S.scan(bc('SUA01')); S.makeBasket(); await S.syncBasket();
  net.up = false; await S.editBasket(); await S.scan(bc('MI01')); S.makeBasket(); await S.syncBasket();
  const ref = S.getState().basket.ref;
  net.up = true; await S.syncBasket();
  const st = S.getState(); assert.equal(st.basket.synced, true); assert.equal(st.basket.ref, ref); assert.equal(st.basket.count, 2); assert.equal(st.session.transaction.code, ref);
});

test('mất mạng: quay lại mua tiếp, quét thêm; có mạng mà hỏi trạng thái trước thì không bị kéo về mã cũ', async () => {
  net.up = true; await S.openSession({ fresh: true }); S.setBasket(null);
  await S.scan(bc('SUA01')); S.makeBasket(); await S.syncBasket();
  net.up = false; await S.editBasket(); await S.scan(bc('MI01')); net.up = true;
  await S.refreshSession(); assert.equal(S.getState().basket, null);
  await S.flush(); assert.deepEqual(items().sort(), [['MI01', 1], ['SUA01', 1]]);
});

test('tăng số lượng bằng nút cộng sau khi mã cũ được thu: phần tăng thêm vào giỏ mới', async () => {
  let b = await reopened(); await paid(b.ref, b.total, 'C6');
  await S.setQty(S.getState().session.items[0].id, 3);
  assert.deepEqual(items(), [['SUA01', 2]]);
  // mất mạng: tăng dòng đã trả, tăng dòng quét thêm đã có trên máy chủ, giảm dòng đã trả thì không sao
  b = await reopened(); await S.scan(bc('MI01'));
  const [a, m] = S.getState().session.items;
  net.up = false; await S.setQty(a.id, 2); await S.setQty(m.id, 4); await paid(b.ref, b.total, 'C7'); net.up = true;
  await S.flush();
  assert.deepEqual(items().sort(), [['MI01', 4], ['SUA01', 1]]);
  // cùng một dòng: đã trả 1, trên máy chủ 2 (dòng được chuyển sang giỏ mới với 1), khách muốn tổng 5
  b = await reopened(); await S.setQty(S.getState().session.items[0].id, 2);
  net.up = false; await S.setQty(S.getState().session.items[0].id, 5); await paid(b.ref, b.total, 'C8'); net.up = true;
  await S.flush(); assert.deepEqual(items(), [['SUA01', 4]]);
});

test('giỏ tạo trước bản 7.0 (chưa có pos_point) cũng giữ được mặt hàng quét thêm', async () => {
  const b = await reopened(); app.ctx.db.prepare('UPDATE transactions SET pos_point = NULL').run();
  await paid(b.ref, b.total, 'C9');
  assert.equal((await S.scan(bc('MI01'))).ok, true); assert.deepEqual(items(), [['MI01', 1]]);
});

test('câu trả lời cũ tới sau khi vừa tạo mã: không đè lên giỏ đang chờ thu', async () => {
  net.up = true; await S.openSession({ fresh: true }); S.setBasket(null); await S.scan(bc('SUA01'));
  const slow = S.refreshSession(); // đọc trạng thái lúc chưa tạo mã, trả lời chậm
  const hold = net.app; net.app = { inject: (o) => hold.inject(o) };
  S.makeBasket(); await S.syncBasket(); await slow; net.app = hold;
  assert.equal(S.getState().session.transaction?.status, 'awaiting_counter');
});

test('rớt mạng đúng lúc mở khóa giỏ: hàng đợi còn nguyên; hơn 100 lần quét vẫn gửi đủ', async () => {
  net.up = true; await S.openSession({ fresh: true }); S.setBasket(null);
  await S.scan(bc('SUA01')); S.makeBasket(); await S.syncBasket();
  net.up = false; await S.editBasket(); await S.scan(bc('MI01')); S.makeBasket(); await S.syncBasket(); net.up = true;
  const real = net.app; net.app = { inject: (o) => (o.url.endsWith('/unlock') ? Promise.reject(Object.assign(new Error('net'), { status: 0 })) : real.inject(o)) };
  await S.syncBasket(); assert.equal(S.getState().queue.length, 1); net.app = real;
  await S.syncBasket(); assert.equal(S.getState().basket.count, 2);
  await S.openSession({ fresh: true }); S.setBasket(null);
  net.up = false; for (let i = 0; i < 60; i++) { await S.scan(bc('MI01')); await S.scan(bc('SUA01')); } net.up = true;
  await S.flush(); assert.equal(S.getState().queue.length, 0); assert.deepEqual(items().sort(), [['MI01', 60], ['SUA01', 60]]);
});

test('nhiều lượt quét và gửi chen nhau lúc giỏ còn khóa: không mất, không gấp đôi', async () => {
  for (const late of [false, true]) {
    net.up = true; await S.openSession({ fresh: true }); S.setBasket(null);
    await S.scan(bc('SUA01')); S.makeBasket(); await S.syncBasket(); const { ref, total } = S.getState().basket;
    net.up = false; await S.editBasket(); net.up = true;
    if (late) await paid(ref, total, 'C10');
    await Promise.all([S.scan(bc('MI01')), S.refreshSession(), S.scan(bc('MI01')), S.flush(), S.scan(bc('MI01')), S.refreshSession()]);
    await S.flush();
    assert.deepEqual(items().sort(), late ? [['MI01', 3]] : [['MI01', 3], ['SUA01', 1]]); assert.equal(S.getState().queue.length, 0);
  }
});

test('mất mạng: bấm cộng rồi quét thêm cùng mặt hàng, mã cũ được thu: không mất lần quét', async () => {
  const b = await reopened(); await S.setQty(S.getState().session.items[0].id, 2);
  await paid(b.ref, b.total, 'C11');
  net.up = false; await S.setQty(S.getState().session.items[0].id, 3); await S.scan(bc('SUA01')); net.up = true;
  await S.flush(); assert.deepEqual(items(), [['SUA01', 3]]);
});

test('mất mạng: quét thêm mặt hàng đã có rồi bấm "+" ở dòng đó thì đủ cả hai', async () => {
  net.up = true; await S.openSession({ fresh: true }); S.setBasket(null);
  await S.scan(bc('SUA01'));
  net.up = false; await S.scan(bc('SUA01'));
  const line = () => { const v = S.cartView(S.getState()); return [v.items[0]?.qty ?? 0, v.pendingCount]; };
  const press = async (d) => { const it = S.cartView(S.getState()).items[0]; await S.setQty(it.id, it.qty + d); };
  assert.deepEqual(line(), [1, 1]);
  await press(1); assert.deepEqual(line(), [2, 1]);
  await press(1); await press(-1); assert.deepEqual(line(), [2, 1]);
  await S.scan(bc('SUA01')); await press(1); assert.deepEqual(line(), [3, 2]);
  assert.deepEqual(S.basketItems(S.getState()).map((i) => i.qty), [5]);
  net.up = true; await S.flush(); assert.deepEqual(items(), [['SUA01', 5]]);
});

test('bấm "+" sau khi quét lúc mất mạng, mã cũ được thu: giỏ mới chỉ còn phần chưa trả, không cộng hai lần', async () => {
  const b = await reopened();
  net.up = false; await S.scan(bc('SUA01')); const it = S.cartView(S.getState()).items[0]; await S.setQty(it.id, it.qty + 1); // muốn 3, đã trả 1
  net.up = true; await paid(b.ref, b.total, 'C71');
  await S.flush(); await S.refreshSession(); await S.flush();
  assert.deepEqual(items(), [['SUA01', 2]]);
});

test('thu ngân vừa quét mã: không sửa được giỏ; quét thêm lúc mất mạng thì giữ trên máy rồi gửi đủ khi hết khóa', async () => {
  const seen = (ref) => call(app, 'GET', `/api/pos/v1/baskets/${ref}?pointCode=SP-Q7`, { token: key });
  const free = () => app.ctx.db.prepare('UPDATE transactions SET pos_seen_at = ? WHERE pos_seen_at IS NOT NULL').run(new Date(Date.now() - 6 * 60_000).toISOString());
  const start = async () => { free(); net.up = true; await S.openSession({ fresh: true }); S.setBasket(null); await S.scan(bc('SUA01')); S.makeBasket(); await S.syncBasket(); return S.getState().basket; };
  for (const payFirst of [false, true]) for (const till of ['mở khóa', 'thu mã cũ']) {
    const b = await start();
    assert.equal((await seen(b.ref)).status, 200);
    await assert.rejects(S.editBasket(), /Thu ngân vừa quét mã/); assert.equal(S.getState().basket.ref, b.ref);
    await assert.rejects(S.openSession({ fresh: true }), { code: 'SCANNED' });
    net.up = false; await S.editBasket(); await S.scan(bc('MI01')); if (payFirst) { S.makeBasket(); await S.syncBasket(); } net.up = true;
    for (let i = 0; i < 3; i++) { await S.flush(); await S.syncBasket(); await S.refreshSession(); }
    assert.equal(S.getState().queue.length, 1, 'lần quét còn trên máy');
    if (!payFirst) { const r = await S.scan(bc('MI01')); assert.equal(r.pending, true); assert.equal(r.held, true); }
    if (payFirst) { assert.equal(S.getState().basket.synced, false); assert.match(S.getState().basket.error, /Thu ngân vừa quét mã/); }
    if (till === 'mở khóa') free(); else await paid(b.ref, b.total, `H${b.ref}`);
    if (payFirst) { await S.syncBasket(); assert.equal(S.getState().basket.synced, true); assert.equal(S.getState().basket.error, null); } else await S.flush();
    assert.equal(S.getState().queue.length, 0);
    assert.deepEqual(items().sort(), till === 'mở khóa' ? [['MI01', payFirst ? 1 : 2], ['SUA01', 1]] : [['MI01', payFirst ? 1 : 2]]);
  }
  // Rời màn mã QR lúc mất mạng mà chưa quét thêm gì, bấm Thanh toán lại: quay về đúng mã thu ngân đang giữ
  const b = await start(); await seen(b.ref);
  net.up = false; await S.editBasket(); S.makeBasket(); await S.syncBasket(); net.up = true; await S.syncBasket();
  assert.equal(S.getState().basket.ref, b.ref); assert.equal(S.getState().basket.synced, true); free();
});
