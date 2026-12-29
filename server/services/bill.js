// Bill (hóa đơn bán hàng) cho khách xem và tải PDF. Bill thật lấy từ Dsmart POS; chưa có thì dùng tạm tính của BRG và ghi rõ.
import fs from 'node:fs';
import PDFDocument from 'pdfkit';
import { getSetting } from '../db.js';
import { billAt } from '../util.js';

const FONT = new URL('../assets/fonts/', import.meta.url);
const font = (n) => fs.readFileSync(new URL(n, FONT));

const METHOD = { mixed: 'Nhiều hình thức', cash: 'Tiền mặt', qr_transfer: 'Chuyển khoản', card: 'Thẻ', ewallet: 'Ví điện tử', pos: 'Tại quầy', basket: 'Tại quầy' };

/** Link hóa đơn điện tử và link giao dịch do Dsmart POS gửi kèm khi báo thanh toán (hoặc gửi bổ sung sau). */
export const linksOf = (tx) => ({ invoiceUrl: tx.pos_invoice_url || null, transactionUrl: tx.pos_transaction_url || null });

const r3 = (n) => Math.round(n * 1000) / 1000; // cộng số kg lẻ không để đuôi 0,30000000000000004
/** Không so số lượng: hàng cân, hoặc Dsmart POS báo số lẻ (chắc chắn là số kg, ví dụ nhãn cân "chưa có giá"). */
const loose = (weighed, posQty) => weighed || !Number.isInteger(r3(posQty));
/** Số mặt hàng trong đơn Dsmart POS để hiện cho khách: hàng cân đếm theo số túi đã quét (không có trong giỏ thì tính 1), không cộng số kg. */
export function posCount(cartItems, posLines) {
  const cart = new Map(); for (const i of cartItems) { const k = String(i.barcode); cart.set(k, { qty: (cart.get(k)?.qty || 0) + i.qty, weighed: !!i.weighed }); }
  const pos = new Map(); for (const l of posLines) { const k = String(l.barcode || l.name); pos.set(k, (pos.get(k) || 0) + l.qty); }
  let n = 0; for (const [k, q] of pos) { const c = cart.get(k); n += loose(c?.weighed, q) ? c?.qty || 1 : r3(q); }
  return n;
}

/** Hàng cân: giỏ ghi số túi, Dsmart POS ghi số kg nên không so số lượng, chỉ xem có hay không. So giỏ khách quét với các dòng Dsmart POS: mặt hàng bớt đi, thêm vào hoặc đổi số lượng. */
export function diffLines(cartItems, posLines) {
  const cart = new Map(); for (const i of cartItems) cart.set(String(i.barcode), { name: i.name, qty: i.qty, weighed: !!i.weighed });
  const pos = new Map();
  for (const l of posLines) { const k = String(l.barcode || l.name); pos.set(k, { name: l.name, qty: r3((pos.get(k)?.qty || 0) + l.qty) }); }
  const removed = [], added = [], changed = [];
  for (const [bc, c] of cart) { const q = pos.get(bc); if (!q) removed.push({ barcode: bc, name: c.name, qty: c.qty }); else if (q.qty !== c.qty && !loose(c.weighed, q.qty)) changed.push({ barcode: bc, name: c.name, from: c.qty, to: q.qty }); }
  for (const [bc, q] of pos) if (!cart.has(bc)) added.push({ barcode: bc, name: q.name, qty: q.qty });
  return { removed, added, changed, same: !removed.length && !added.length && !changed.length };
}
/**
 * Số lượng và giá trị hàng thu ngân THÊM ở quầy so với giỏ khách quét (khách lấy mà chưa quét), và số lượng khách BỚT.
 * Giá trị hàng thêm tính theo đơn giá bình quân của dòng trong đơn Dsmart POS.
 */
export function extraOf(cartItems, posLines) {
  const cart = new Map(); for (const i of cartItems) cart.set(String(i.barcode), (cart.get(String(i.barcode)) || 0) + i.qty);
  const weighed = new Set(cartItems.filter((i) => i.weighed).map((i) => String(i.barcode)));
  const whole = (n) => Math.ceil(r3(n)); // cột số lượng là số nguyên: hàng cân thêm tại quầy (0,75 kg) tính là 1
  const pos = new Map();
  for (const l of posLines) { const k = String(l.barcode || l.name); const c = pos.get(k) || { qty: 0, total: 0 }; c.qty += l.qty; c.total += l.lineTotal; pos.set(k, c); }
  let extraQty = 0, extraValue = 0, lessQty = 0;
  for (const [k, p] of pos) {
    if (cart.has(k) && loose(weighed.has(k), p.qty)) continue;
    const inCart = cart.get(k) || 0, unit = p.qty ? p.total / p.qty : 0;
    if (p.qty > inCart) { extraQty += whole(p.qty - inCart); extraValue += Math.round((p.qty - inCart) * unit); }
  }
  for (const [k, q] of cart) { const p = pos.get(k)?.qty || 0; if (p > 0 && loose(weighed.has(k), p)) continue; if (q > p) lessQty += whole(q - p); }
  return { extraQty, extraValue, lessQty };
}
/** Khác biệt giữa giỏ khách quét và đơn Dsmart POS đã thanh toán (null nếu Dsmart POS không gửi dòng hàng). */
export const cartDiffOf = (tx) => (tx.pos_bill_json ? diffLines(JSON.parse(tx.items_json), JSON.parse(tx.pos_bill_json)) : null);

export function billOf(ctx, tx) {
  const { db } = ctx;
  const store = db.prepare('SELECT * FROM stores WHERE id = ?').get(tx.store_id);
  const posLines = tx.pos_bill_json ? JSON.parse(tx.pos_bill_json) : null;
  const items = posLines || JSON.parse(tx.items_json).map((i) => ({ barcode: i.barcode, name: i.weighed ? `${i.name} (hàng cân, tính tại quầy)` : i.name, qty: i.qty, unitPrice: i.price, discount: i.discount || 0, lineTotal: i.price * i.qty - (i.discount || 0) }));
  const total = tx.pos_amount ?? tx.total;
  // Dsmart POS có thể giảm ở cấp hóa đơn (voucher, làm tròn...) nên tổng tiền khác tổng các dòng: hiện phần chênh để bill cộng đúng.
  const refunds = db.prepare('SELECT * FROM refunds WHERE transaction_id = ? ORDER BY id').all(tx.id).map((r) => ({ amount: r.amount, reason: r.reason, at: r.created_at, lines: r.lines_json ? JSON.parse(r.lines_json) : [] }));
  const refundTotal = refunds.reduce((a, r) => a + r.amount, 0);
  const adjustment = posLines ? total - items.reduce((a, l) => a + l.lineTotal, 0) : 0;
  return {
    id: tx.id, code: tx.cart_code, storeName: store?.name || tx.store_id, storeAddress: store?.address || '',
    paidAt: billAt(tx), method: tx.method, methodLabel: METHOD[tx.method] || tx.method, cashier: tx.pos_cashier || null,
    refunds, refundTotal, netTotal: total - refundTotal, lines: items, discount: items.reduce((a, l) => a + (l.discount || 0), 0), adjustment, total,
    posOrderRef: tx.pos_order_ref || null, ...linksOf(tx),
    provisional: !posLines // true: chưa có bill thật từ Dsmart POS, đây là tạm tính của BRG
  };
}

const vnd = (n) => `${Math.round(n).toLocaleString('vi-VN')}₫`;
const when = (iso) => (iso ? new Date(iso).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false }) : '');

/** Vẽ bill thành PDF khổ hẹp (như phiếu in), trả về Buffer. */
export function billPdf(b) {
  const W = 300, M = 18;
  const height = 250 + b.lines.length * 34 + (b.refundTotal ? 70 + b.refunds.reduce((a, r) => a + Math.max(1, r.lines.length), 0) * 24 : 0) + (b.invoiceUrl ? 40 : 0) + (b.transactionUrl ? 40 : 0) + (b.provisional ? 30 : 0);
  const doc = new PDFDocument({ size: [W, height], margin: M, info: { Title: `Bill ${b.code}`, Author: 'BRG Scan & Checkout' } });
  doc.registerFont('r', font('DejaVuSans.ttf')); doc.registerFont('b', font('DejaVuSans-Bold.ttf'));
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((res) => doc.on('end', () => res(Buffer.concat(chunks))));
  const inner = W - M * 2;
  const rule = () => { doc.moveTo(M, doc.y + 2).lineTo(W - M, doc.y + 2).dash(2, { space: 2 }).strokeColor('#999').stroke().undash(); doc.moveDown(0.6); };
  const row = (l, r, bold) => { const y = doc.y; doc.font(bold ? 'b' : 'r').text(l, M, y, { width: inner - 90 }); doc.font(bold ? 'b' : 'r').text(r, W - M - 90, y, { width: 90, align: 'right' }); };

  doc.font('b').fontSize(13).text('BRG Scan & Checkout', { align: 'center' });
  doc.font('r').fontSize(9).text(b.storeName, { align: 'center' });
  if (b.storeAddress) doc.text(b.storeAddress, { align: 'center' });
  doc.moveDown(0.6); rule();
  doc.fontSize(8.5).font('r');
  doc.text(`Mã giỏ: ${b.code}`); doc.text(`Thời gian: ${when(b.paidAt)}`); doc.text(`Hình thức: ${b.methodLabel}${b.cashier ? ` · Thu ngân ${b.cashier}` : ''}`);
  if (b.posOrderRef) doc.text(`Mã bill Dsmart POS: ${b.posOrderRef}`);
  doc.moveDown(0.4); rule();
  for (const l of b.lines) {
    doc.fontSize(9).font('r').text(l.name, M, doc.y, { width: inner });
    doc.fontSize(8.5).fillColor('#555'); row(`${l.qty} × ${vnd(l.unitPrice)}${l.discount ? ` (giảm ${vnd(l.discount)})` : ''}`, vnd(l.lineTotal)); doc.fillColor('#000'); doc.moveDown(0.4);
  }
  rule();
  doc.fontSize(9);
  if (b.discount) { row('Khuyến mãi', `−${vnd(b.discount)}`); doc.moveDown(0.3); }
  if (b.adjustment) { row('Điều chỉnh theo hóa đơn', `${b.adjustment < 0 ? '−' : '+'}${vnd(Math.abs(b.adjustment))}`); doc.moveDown(0.3); }
  doc.fontSize(11); row('Tổng thanh toán', vnd(b.total), true);
  if (b.refundTotal) {
    doc.moveDown(0.5); doc.fontSize(9).font('b').text('Đã hoàn trả', M, doc.y);
    for (const r of b.refunds) for (const l of (r.lines.length ? r.lines : [{ name: r.reason || 'Hoàn trả', qty: '', amount: r.amount }])) { doc.fontSize(8.5).font('r').fillColor('#555'); row(`${l.name}${l.qty ? ` × ${l.qty}` : ''}`, `−${vnd(l.amount)}`); doc.fillColor('#000'); doc.moveDown(0.3); }
    doc.fontSize(11); row('Thực thanh toán', vnd(b.netTotal), true);
  }
  doc.moveDown(0.8);
  if (b.invoiceUrl) { doc.fontSize(7.5).font('b').fillColor('#000').text('Hóa đơn điện tử:', M, doc.y, { width: inner }); doc.font('r').fillColor('#1c5fa8').text(b.invoiceUrl, M, doc.y, { width: inner, link: b.invoiceUrl }); doc.moveDown(0.3); }
  if (b.transactionUrl) { doc.fontSize(7.5).font('b').fillColor('#000').text('Chi tiết giao dịch:', M, doc.y, { width: inner }); doc.font('r').fillColor('#1c5fa8').text(b.transactionUrl, M, doc.y, { width: inner, link: b.transactionUrl }); doc.moveDown(0.3); }
  if (b.provisional) doc.fontSize(7.5).font('r').fillColor('#9a5b00').text('Đây là tạm tính của ứng dụng, chưa có bill chính thức từ máy tính tiền. Số tiền thực trả theo hóa đơn của cửa hàng.', M, doc.y, { width: inner }).fillColor('#000');
  doc.moveDown(0.4).fontSize(8).font('r').text('Cảm ơn quý khách', { align: 'center' });
  doc.end();
  return done;
}
