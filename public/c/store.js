// Trạng thái PWA khách: mã thiết bị, phiên mua sắm, hàng đợi thao tác khi mất mạng, đồng bộ.
// Giỏ hàng luôn lưu trên máy (localStorage) và đồng bộ lên máy chủ khi có mạng.
import { createApi, useState, useEffect, toast } from '/shared/lib.js';
import { makeBasketRef } from '/shared/basket.js';

// ---------- Lưu trữ cục bộ (có thể bị chặn, nên luôn bọc try/catch) ----------
const LS = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* bộ nhớ đầy hoặc bị chặn */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* bỏ qua */ } }
};
export const local = LS;

// Mã thiết bị là bí mật nên chỉ dùng nguồn ngẫu nhiên mật mã (randomUUID, hoặc getRandomValues khi trang không ở HTTPS); không dùng Math.random.
const uid = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')).slice(0, 32);

// Mã thiết bị: bí mật ngẫu nhiên, đóng vai "chìa khóa" cho phiên và lịch sử của khách.
export const deviceId = (() => {
  let id = LS.get('brg.device');
  if (!id || !/^[A-Za-z0-9_-]{16,64}$/.test(id)) { id = uid() + uid().slice(0, 8); LS.set('brg.device', id); }
  return id;
})();
try { navigator.storage?.persist?.(); } catch { /* không bắt buộc */ }

export const api = createApi({ base: '/api/c', headers: () => ({ 'x-device-id': deviceId }) });

// ---------- Trạng thái toàn cục ----------
const saved = LS.get('brg.c.v1', {}) || {};
let state = {
  storeCode: saved.storeCode || null,
  store: saved.store || null,        // thông tin chi nhánh (tên, cách thanh toán)
  session: saved.session || null,    // bản nhìn phiên từ máy chủ
  queue: saved.queue || [],          // thao tác chưa gửi được
  issues: [],                        // lỗi phát hiện khi đồng bộ nền
  receipt: saved.receipt || null,    // bản lưu QR biên nhận để xem khi mất mạng
  notice: saved.notice || null,      // đơn vừa được thu theo mã cũ, để báo khách ở giỏ mới
  basket: saved.basket || null,      // giỏ QR đưa cho Dsmart POS: lưu trên máy để mở lại được khi mất mạng hoặc tắt trình duyệt
  online: navigator.onLine,
  syncing: false,
  booted: false
};
const subs = new Set();
function persist() {
  LS.set('brg.c.v1', { storeCode: state.storeCode, store: state.store, session: state.session, queue: state.queue, receipt: state.receipt, basket: state.basket, notice: state.notice });
}
export function setState(patch) {
  state = { ...state, ...patch };
  persist();
  subs.forEach((f) => f(state));
}
export const getState = () => state;
export function useStore() {
  const [s, set] = useState(state);
  useEffect(() => { subs.add(set); set(state); return () => subs.delete(set); }, []);
  return s;
}

// ---------- Tính giỏ hàng (cộng thao tác đang chờ đồng bộ) ----------
const lineDiscount = (it) => (it.promoMin && it.promoOff ? Math.floor(it.qty / it.promoMin) * it.promoOff : 0);

/** Số lần quét cùng mặt hàng đang nằm trước vị trí n của hàng đợi. Số lượng ở thao tác setQty là số tuyệt đối đã gồm các lần quét này. */
const sameCode = (a, b) => String(a ?? '').replace(/^0+/, '') === String(b ?? '').replace(/^0+/, '');
const scansBefore = (queue, n, it) => (it ? queue.slice(0, n).filter((o) => o.type === 'scan' && (sameCode(o.barcode, it.barcode) || sameCode(o.barcode, it.sku))).length : 0);

/** Giỏ hàng để hiển thị: bản từ máy chủ + thao tác chưa gửi (đổi số lượng, xóa) + mặt hàng quét khi mất mạng. */
export function cartView(s) {
  const server = s.session?.items || [];
  const over = new Map(); // itemId -> qty mới
  const pending = new Map(); // barcode -> số lần quét chờ đồng bộ
  for (const [n, op] of s.queue.entries()) {
    if (op.type === 'setQty') over.set(op.itemId, Math.max(0, op.qty - scansBefore(s.queue, n, server.find((it) => it.id === op.itemId)))); // các lần quét chờ gửi hiện ở dòng riêng
    else if (op.type === 'remove') over.set(op.itemId, 0);
    else if (op.type === 'scan') pending.set(op.barcode, (pending.get(op.barcode) || 0) + 1);
  }
  const items = server.map((it) => ({ ...it, qty: over.has(it.id) ? over.get(it.id) : it.qty }))
    .filter((it) => it.qty > 0)
    .map((it) => {
      const d = lineDiscount(it);
      return { ...it, discount: d, lineTotal: it.price * it.qty - d };
    });
  const subtotal = items.reduce((a, i) => a + i.price * i.qty, 0);
  const discount = items.reduce((a, i) => a + i.discount, 0);
  const pendingList = [...pending.entries()].map(([barcode, qty]) => ({ barcode, qty }));
  return {
    items, pending: pendingList,
    pendingCount: pendingList.reduce((a, p) => a + p.qty, 0),
    itemCount: items.reduce((a, i) => a + i.qty, 0),
    subtotal, discount, total: subtotal - discount,
    ageRestricted: items.some((i) => i.ageRestricted)
  };
}

// ---------- Cửa hàng & phiên ----------
export async function loadStore(code) {
  const store = await api.get(`/store/${encodeURIComponent(code)}`);
  setState({ storeCode: store.id, store });
  return store;
}

export function setStoreCode(code) {
  const c = String(code || '').toUpperCase();
  if (c && c !== state.storeCode) setState({ storeCode: c, store: null, session: null, queue: [], issues: [], notice: null });
}

/** Mở (hoặc nối lại) phiên mua sắm. Trả về { resumed } để màn hình hỏi khách. */
export async function openSession({ fresh = false } = {}) {
  const r = await api.post('/sessions', { storeId: state.storeCode, fresh });
  setState({ session: r.session, queue: fresh ? [] : state.queue, issues: [], ...(fresh ? { notice: null } : {}) });
  return r;
}

export function resetSession() { setState({ session: null, queue: [], issues: [] }); }

export async function refreshSession() {
  if (!state.session) {
    // Mất dữ liệu trang (iOS xóa bộ nhớ, đổi trình duyệt cùng cookie): hỏi máy chủ xem còn giỏ đang dở không.
    if (!state.storeCode) return null;
    try {
      const r = await api.get(`/sessions/current?storeId=${encodeURIComponent(state.storeCode)}`);
      if (!r.session || ['abandoned', 'exited'].includes(r.session.status)) return null;
      setState({ session: r.session, online: true });
      if (r.session.transaction?.status === 'paid') saveReceipt(r.session.transaction);
      adoptBasket(r.session);
      return { session: r.session, ended: false };
    } catch { return null; }
  }
  const before = state.session;
  try {
    const r = await api.get(`/sessions/${before.id}`);
    if (state.session !== before) return null; // giỏ đã đổi trong lúc chờ (vừa tạo mã, vừa quét, vừa chuyển giỏ): câu trả lời này đã cũ
    const ended = ['abandoned', 'exited'].includes(r.session.status) || (r.session.status === 'paid' && r.session.transaction?.exitStatus === 'exited');
    setState({ session: r.session, online: true });
    if (r.session.transaction?.status === 'paid') saveReceipt(r.session.transaction);
    adoptBasket(r.session);
    await leaveSettled();
    return { session: r.session, ended };
  } catch (e) {
    if (e.status === 0) { setState({ online: false }); return null; }
    if (e.code === 'SESSION_NOT_FOUND') { setState({ session: null, queue: [] }); return null; }
    throw e;
  }
}

// ---------- Giỏ QR cho Dsmart POS ----------
/**
 * Máy chủ báo giỏ này đã trả tiền xong (Dsmart POS báo thu theo mã cũ) mà điện thoại không ở màn mã QR.
 * Còn mặt hàng chưa trả (quét chưa gửi, hoặc máy chủ đã tách sang giỏ mới): chuyển sang giỏ mới, giữ nguyên các lần quét. Không còn gì: hiện màn đã thanh toán.
 */
const skuOf = new Map(); // mã dòng -> mã hàng của giỏ mới (mã dòng không đổi khi máy chủ chuyển sang)
async function leaveSettled() {
  const old = state.session;
  if (!old?.settled || state.basket?.synced) return;
  const tx = old.transaction;
  // Các thao tác chưa gửi, tính lại cho giỏ mới. Đổi số lượng là "tổng muốn mua", nên trừ phần đã trả.
  const rest = () => {
    const out = [], last = new Map(state.queue.map((o, n) => [o.type === 'scan' ? `s${n}` : o.itemId, n])); // mỗi dòng chỉ cần lần đổi số lượng cuối
    for (const [n, o] of state.queue.entries()) {
      if (o.type === 'scan') { out.push(o); continue; }
      if (last.get(o.itemId) !== n) continue;
      const it = old.items.find((x) => x.id === o.itemId);
      const sku = it?.sku ?? skuOf.get(o.itemId);
      const qty = o.type === 'remove' ? 0 : o.qty - (old.paidQty?.[sku] || 0);
      // Dòng máy chủ đã chuyển sang giỏ mới (mã dòng giữ nguyên): giữ đúng thứ tự, vì số lượng này đã gồm các lần quét đứng trước, kể cả lần quét máy chủ đã nhận mà điện thoại chưa biết.
      if (!it) out.push({ ...o, type: 'setQty', qty: Math.max(0, qty) });
      else for (let k = scansBefore(state.queue, n, it); k < qty; k++) out.push({ id: `${o.id}-${k}`, type: 'scan', barcode: it.barcode });
    }
    return out;
  };
  if (!rest().length && (state.basket || !old.carryOver)) {
    setState({ queue: [], basket: { ref: tx.code, qrShort: null, total: tx.total, count: tx.itemCount, pending: 0, synced: true, at: Date.now() } });
    return;
  }
  const r = await api.post('/sessions', { storeId: old.storeId }); // lỗi mạng: giữ nguyên hàng đợi, lần sau thử lại
  if (state.session?.id !== old.id) return;
  for (const i of r.session.items) skuOf.set(i.id, i.sku);
  setState({ session: r.session, queue: rest(), notice: { txId: tx.id, code: tx.code } });
  toast(`Đơn ${tx.code} đã thanh toán xong. Giỏ chỉ còn các mặt hàng chưa trả tiền`);
}
export const dismissNotice = () => setState({ notice: null });
export const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
/** Khách để lại email nhận bill: lưu trên máy và gửi lên máy chủ khi giỏ đã đồng bộ (hoặc đã thanh toán thì gửi bill ngay). */
export async function setBillEmail(email, txId) {
  const e = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(e)) throw new Error('Email chưa đúng');
  local.set('brg.c.email', e);
  if (state.basket) setState({ basket: { ...state.basket, email: e } });
  const id = txId || (state.basket?.synced ? state.session?.transaction?.id : null);
  if (id) { const r = await api.post(`/transactions/${encodeURIComponent(id)}/bill-email`, { email: e }); await refreshSession(); return r.status; }
  return 'saved';
}


/** Mặt hàng để đưa vào QR: giỏ đã đồng bộ cộng cả mặt hàng quét lúc mất mạng (chỉ cần mã vạch và số lượng). */
export function basketItems(st) {
  const v = cartView(st);
  const m = new Map();
  for (const it of v.items) m.set(it.barcode, (m.get(it.barcode) || 0) + it.qty);
  for (const p of v.pending) m.set(p.barcode, (m.get(p.barcode) || 0) + p.qty);
  return [...m].map(([barcode, qty]) => ({ barcode, qty }));
}

/** Máy chủ đã có giỏ khóa (mở lại trên trình duyệt khác, mất dữ liệu trang): lấy lại QR từ máy chủ. */
function adoptBasket(session) {
  const tx = session?.transaction;
  if (tx?.status === 'awaiting_counter' && state.queue.length && (!state.basket || (!state.basket.synced && state.basket.ref !== tx.code))) return; // khách đã quay lại mua tiếp lúc mất mạng (hoặc đã bấm Thanh toán lại), còn lần quét chưa gửi: gửi xong mới tính, không hiện lại mã cũ
  if (tx?.method === 'basket' && tx.basketQr && (tx.status === 'awaiting_counter' || tx.status === 'paid')) {
    const b = state.basket;
    if (!b || b.ref !== tx.code) setState({ basket: { ref: tx.code, qrShort: tx.basketQr, total: tx.total, count: tx.itemCount, pending: 0, synced: true, at: Date.parse(tx.createdAt) } });
    else if (!b.synced || b.total !== tx.total) setState({ basket: { ...b, qrShort: tx.basketQr, total: tx.total, count: tx.itemCount, pending: 0, synced: true } });
  }
}

/** Bấm Thanh toán: tạo QR ngay từ giỏ trên máy (không cần mạng), rồi đồng bộ lên máy chủ khi có thể. */
export function makeBasket() {
  const items = basketItems(state);
  if (!items.length) throw new Error('Giỏ hàng đang trống');
  const max = state.store?.maxCartItems || 60;
  if (items.length > max) throw new Error(`Giỏ có ${items.length} mặt hàng khác nhau, tối đa ${max}. Hãy bỏ bớt, thanh toán phần này rồi quét giỏ mới cho phần còn lại`);
  const v = cartView(state);
  const rememberedMail = local.get('brg.c.email', '');
  const point = state.store?.pointCode;
  if (!point) throw new Error('Cửa hàng chưa có Mã điểm nên chưa thanh toán được. Hãy báo nhân viên');
  const ref = makeBasketRef(state.storeCode);
  setState({ basket: { ref, qrShort: null, total: v.total, count: v.itemCount + v.pendingCount, pending: v.pendingCount, synced: false, at: Date.now(), error: null, email: state.store?.emailEnabled && EMAIL_RE.test(rememberedMail) ? rememberedMail : '' } });
  syncBasket();
}

let syncing = null;
export async function syncBasket() {
  if (syncing) return syncing;
  const b = state.basket;
  if (!b || b.synced || !state.session) return null;
  syncing = (async () => {
    try {
      if (state.queue.length) { const m = await flush(); if (m === null) return; }
      if (!state.basket || state.basket.ref !== b.ref) return;
      const r = await api.post(`/sessions/${state.session.id}/basket`, { ref: b.ref, email: state.basket.email || undefined });
      const tx = r.transaction;
      setState({ session: r.session, online: true, basket: { ...state.basket, synced: true, total: tx.total, count: tx.itemCount, qrShort: tx.basketQr || null, pending: 0, error: null } });
    } catch (e) {
      if (e.status === 0) { setState({ online: false }); return; }
      await refreshSession().catch(() => {});
      if (state.basket?.ref === b.ref) setState({ basket: { ...state.basket, error: e.message } });
    } finally { syncing = null; }
  })();
  return syncing;
}

// ---------- Bill ----------
const BILLS = 'brg.c.bills';
const cachedBills = () => LS.get(BILLS, {}) || {};
export const cachedBill = (id) => cachedBills()[id] || null;
/** Lấy bill: có mạng thì lấy mới và lưu lại trên máy để xem được khi mất mạng. */
export async function loadBill(id) {
  try {
    const r = await api.get(`/transactions/${encodeURIComponent(id)}/bill`);
    const all = cachedBills(); all[id] = r.bill;
    const keys = Object.keys(all); for (const k of keys.slice(0, Math.max(0, keys.length - 20))) delete all[k];
    LS.set(BILLS, all);
    return r.bill;
  } catch (e) { const c = cachedBill(id); if (c && e.status === 0) return c; throw e; }
}
export async function loadPublicBill(token) { return (await api.get(`/bill/${encodeURIComponent(token)}`)).bill; }
export async function downloadPublicBillPdf(token, code) {
  const res = await fetch(`/api/c/bill/${encodeURIComponent(token)}/pdf`);
  if (!res.ok) throw new Error('Không tải được bill PDF');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = `bill-${code || 'bill'}.pdf`; a.rel = 'noopener'; a.target = '_blank';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
/** Tải bill PDF về máy (iOS có thể mở ra tab mới, khách dùng nút Chia sẻ để lưu). */
export async function downloadBillPdf(id, code) {
  const res = await fetch(`/api/c/transactions/${encodeURIComponent(id)}/bill.pdf`, { headers: { 'x-device-id': deviceId } });
  if (!res.ok) throw new Error(res.status === 0 ? 'Cần có mạng để tải PDF' : 'Không tải được bill PDF');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = `bill-${code || id}.pdf`; a.rel = 'noopener'; a.target = '_blank';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const setBasket = (basket) => setState({ basket });

/** Sửa giỏ: bỏ mã QR hiện tại, mở khóa giỏ trên máy chủ nếu có thể. */
export async function editBasket() {
  const synced = state.basket?.synced;
  if (synced && state.session) {
    try { await unlock(); }
    catch (e) {
      // Thu ngân đã nhận đơn, đã thanh toán hoặc quản lý đang xử lý: không rời màn hình QR được, giữ nguyên mã.
      if (['CLAIMED', 'SCANNED', 'ALREADY_PAID', 'HELD'].includes(e.code)) throw new Error(e.code === 'CLAIMED' ? 'Thu ngân đang xử lý đơn này trên máy tính tiền nên chưa tiếp tục mua sắm được. Hãy báo thu ngân hủy đơn rồi thử lại' : e.message);
      /* lỗi mạng: sẽ mở khóa khi có mạng */
    }
  }
  setState({ basket: null });
}

/** Đã thanh toán xong: kết thúc giỏ. Còn mặt hàng quét thêm chưa trả tiền thì mở lại giỏ chứa phần đó, trả về true. */
export async function finishBasket() {
  const sid = state.session?.id;
  const carry = state.session?.carryOver > 0 || (!!state.session?.settled && state.queue.some((o) => o.type === 'scan'));
  setState({ basket: null, session: null, notice: null, queue: carry ? state.queue.filter((o) => o.type === 'scan') : [] });
  if (sid) { try { await api.post(`/sessions/${sid}/finish`); } catch { /* máy chủ sẽ tự dọn giỏ bỏ quên */ } }
  if (!carry) return false;
  try { await openSession(); await flush(); return true; } catch { return false; } // mất mạng: bấm bắt đầu ở trang chủ sẽ mở lại giỏ này
}

function saveReceipt(tx) {
  if (!tx?.receipt) return;
  setState({ receipt: { tx, storeName: state.store?.name || '', savedAt: new Date().toISOString() } });
}

// ---------- Đồng bộ thao tác ----------
let flushing = null;
let flushRetry = false;
const enqueue = (op) => setState({ queue: [...state.queue, op] });

/** Gửi toàn bộ thao tác đang chờ. Trả về Map(id -> kết quả) hoặc null nếu chưa gửi được. */
export function flush(immediate = new Set()) {
  // Lần lượt từng lượt gửi: hai lượt chen nhau lúc đang mở khóa giỏ có thể làm mất lần quét.
  const run = lastFlush.then(() => flushAll(immediate));
  lastFlush = run.catch(() => {});
  return run;
}
let lastFlush = Promise.resolve();
async function flushAll(immediate) {
  const all = new Map();
  for (;;) { // máy chủ nhận tối đa 100 thao tác mỗi lần
    const left = state.queue.length;
    const m = await flushSome(immediate);
    if (m === null) return null;
    for (const [k, v] of m) all.set(k, v);
    if (!state.queue.length || !m.size || state.queue.length >= left) return all;
  }
}
let held = ''; // lý do lần gửi gần nhất bị hoãn vì thu ngân vừa quét mã cũ
async function flushSome(immediate) {
  held = '';
  const sid = state.session?.id;
  const r = await flushOnce(immediate);
  if (r !== 'LOCKED') return r;
  if (state.session?.id !== sid) return await flushOnce(immediate); // luồng khác vừa chuyển sang giỏ mới
  flushRetry = true;
  try {
    if (state.basket?.synced) throw new Error('giữ mã QR đang hiện'); // mã chưa gửi được thì máy chủ còn khóa theo mã cũ: phải mở khóa để gửi các lần quét
    await api.post(`/sessions/${sid}/unlock`); return await flushOnce(immediate);
  } catch (e) {
    if (e.status === 0) { setState({ online: false }); return null; } // rớt mạng: giữ nguyên hàng đợi
    if (e.code === 'SCANNED') { // thu ngân vừa quét mã cũ: giữ các lần quét trên máy, hết thời gian khóa thì gửi tiếp
      held = e.message;
      if (state.basket) setState({ basket: { ...state.basket, error: e.message } }); else toast(e.message);
      return null;
    }
    const seen = await refreshSession();
    if (state.session && state.session.id !== sid) return await flushOnce(immediate); // giỏ cũ đã trả tiền: gửi các lần quét vào giỏ mới
    if (!seen) return null; // chưa biết chắc trạng thái giỏ: giữ hàng đợi, lần sau thử lại
    if (state.basket && !state.session?.settled) { setState({ queue: [] }); toast('Giỏ hàng đã thay đổi ở nơi khác, đã tải lại'); }
    return new Map();
  }
  finally { flushRetry = false; }
}
async function flushOnce(immediate) {
  while (flushing) await flushing.catch(() => {});
  if (!state.queue.length || !state.session) return new Map();
  const ops = state.queue.slice(0, 100);
  flushing = (async () => {
    setState({ syncing: true });
    try {
      const r = await api.post(`/sessions/${state.session.id}/ops`, { ops });
      const sent = new Set(ops.map((o) => o.id));
      const map = new Map(r.results.map((x) => [x.id, x]));
      const issues = [];
      for (const op of ops) {
        const res = map.get(op.id);
        if (res && !res.ok && !immediate.has(op.id) && op.type === 'scan') issues.push({ id: op.id, barcode: op.barcode, code: res.code, name: res.name, message: res.message });
      }
      setState({ queue: state.queue.filter((o) => !sent.has(o.id)), session: r.session, online: true, syncing: false, issues: [...state.issues, ...issues] });
      return map;
    } catch (e) {
      setState({ syncing: false });
      if (e.status === 0) { setState({ online: false }); return null; }
      if (e.code === 'SESSION_LOCKED' && !flushRetry) return 'LOCKED'; // khách đã sửa giỏ nhưng máy chủ còn khóa, hoặc giỏ đã trả tiền
      if (e.code === 'SESSION_LOCKED') return null; // vẫn khóa sau khi đã thử mở: giữ hàng đợi, lần sau thử lại
      if (e.code === 'SESSION_NOT_FOUND') {
        setState({ queue: [] });
        await refreshSession();
        toast('Giỏ hàng đã thay đổi ở nơi khác, đã tải lại');
        return new Map();
      }
      throw e;
    } finally { flushing = null; }
  })();
  return flushing;
}

/** Quét một mã: gửi ngay nếu có mạng, mất mạng thì giữ trong hàng đợi. */
export async function scan(barcode) {
  const op = { id: uid(), type: 'scan', barcode: String(barcode).trim() };
  enqueue(op);
  const map = await flush(new Set([op.id]));
  const r = map?.get(op.id);
  return r || { pending: true, ok: false, held: !!held };
}

export async function setQty(itemId, qty) {
  // Số khách thấy ở dòng này chưa gồm các lần quét còn chờ gửi. Máy chủ xử lý các lần quét đó trước, nên cộng vào để không bị đè mất.
  const it = state.session?.items.find((x) => x.id === itemId);
  const op = { id: uid(), type: 'setQty', itemId, barcode: it?.barcode, qty: qty + scansBefore(state.queue, state.queue.length, it) };
  enqueue(op);
  const map = await flush(new Set([op.id]));
  return map?.get(op.id) || { pending: true, ok: true };
}
export const removeItem = (itemId) => setQty(itemId, 0);

export function dismissIssue(id) { setState({ issues: state.issues.filter((i) => i.id !== id) }); }

// ---------- Khóa giỏ & thanh toán ----------
export async function lock(method, acceptChanges = false, buyer = undefined) {
  if (state.queue.length) { const m = await flush(); if (m === null) throw new Error('Cần có mạng để thanh toán'); }
  const r = await api.post(`/sessions/${state.session.id}/lock`, { method, acceptChanges, buyer });
  setState({ session: r.session });
  return r.transaction;
}
/** Thời điểm khách tự mở khóa giỏ (để phân biệt với việc thu ngân hủy đơn bên Dsmart POS). */
export let lastUnlockAt = 0;
export async function unlock() {
  lastUnlockAt = Date.now();
  const r = await api.post(`/sessions/${state.session.id}/unlock`);
  setState({ session: r.session });
}

// ---------- Theo dõi kết nối ----------
addEventListener('online', async () => { setState({ online: true }); try { await flush(); await syncBasket(); await refreshSession(); } catch { /* lần sau */ } });
addEventListener('offline', () => setState({ online: false }));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.session) { flush().then(() => syncBasket()).then(() => refreshSession()).catch(() => {}); }
});
