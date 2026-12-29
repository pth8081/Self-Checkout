// Việc cần xử lý với Dsmart POS (giỏ QR): những chỗ tiền hoặc hàng có thể sai mà không ai báo.
//   reject: Dsmart POS báo đã thu tiền nhưng BRG từ chối (sai dữ liệu, sai mã điểm, hai máy cùng thu một giỏ...).
//   double: hai mã giỏ của cùng một lần mua đều đã thu tiền và có mặt hàng trùng nhau, khách có thể bị thu hai lần.
//   low:    số tiền thu thấp hơn tạm tính từ 30% trở lên và từ 50.000đ trở lên.
//   unpaid: thu ngân đã quét giỏ ở quầy nhưng quá 10 phút chưa thấy báo thanh toán.
import { bad, notFound, nowIso } from '../util.js';
import { audit } from './audit.js';

export const ISSUE_DAYS = 7;
const UNPAID_MINUTES = 10;
const SHOWN = 200;
const LOW = "t.status = 'paid' AND t.pos_amount IS NOT NULL AND t.pos_amount * 10 <= t.total * 7 AND t.total - t.pos_amount >= 50000";
/** Hàng cân và hàng chưa có giá không nằm trong tạm tính, nên thu CAO hơn tạm tính là bình thường. */
const openTotal = (tx) => JSON.parse(tx.items_json).some((i) => i.weighed || i.noPrice);
export const amountDiffers = (tx) => tx.pos_amount != null && tx.pos_amount !== tx.total && !(tx.pos_amount > tx.total && openTotal(tx));
export const DIFFERS_SQL = `pos_amount IS NOT NULL AND pos_amount <> total AND NOT (pos_amount > total AND (items_json LIKE '%"weighed":true%' OR items_json LIKE '%"noPrice":true%'))`;

const cut = (v, n) => String(v ?? '').trim().slice(0, n);
/** Việc loại k chưa được đánh dấu. Mỗi loại đánh dấu riêng: giải thích xong số tiền thấp không có nghĩa là đã xử lý thu hai lần. */
const open = (k) => `(t.pos_acks IS NULL OR t.pos_acks NOT LIKE '%${k}%')`;
const AUTO_KEEP = 'PAID_MISMATCH'; // báo lại đúng số tiền cũ không có nghĩa là số tiền mới đã được xử lý

/** Lưu một lần báo thanh toán bị từ chối. Dsmart POS thử lại cùng nội dung thì chỉ tăng số lần, không thêm dòng. */
export function recordReject(ctx, scope, code, body, err) {
  const { db } = ctx;
  const cart = cut(code, 64).toUpperCase(), ref = cut(body?.posOrderRef, 64), point = cut(body?.pointCode, 64);
  const n = Number(body?.amount), amount = body?.amount != null && Number.isInteger(n) && Math.abs(n) <= 1e12 ? n : null;
  const raw = amount === null && body?.amount != null ? ` (nhận được: ${cut(JSON.stringify(body.amount), 40)})` : ''; // số lẻ hoặc sai kiểu: giữ nguyên để thấy lý do
  const tx = db.prepare('SELECT id, store_id FROM transactions WHERE cart_code = ? ORDER BY created_at DESC LIMIT 1').get(cart);
  const mine = tx && (!scope.storeId || scope.storeId === tx.store_id) ? tx : null; // giỏ của chi nhánh khác: không gắn vào, để không lộ sang chi nhánh giữ khóa
  const storeId = mine?.store_id || scope.storeId || (point && db.prepare('SELECT id FROM stores WHERE lower(pos_code) = lower(?)').get(point)?.id) || null;
  const errCode = cut(err.code || 'ERROR', 40), ts = nowIso();
  const old = db.prepare('SELECT id FROM pos_rejects WHERE cart_code = ? AND pos_order_ref = ? AND error_code = ? AND COALESCE(amount, -1) = ? AND resolved_at IS NULL ORDER BY id DESC LIMIT 1').get(cart, ref, errCode, amount ?? -1);
  if (old) { db.prepare('UPDATE pos_rejects SET tries = tries + 1, last_at = ? WHERE id = ?').run(ts, old.id); return; }
  db.prepare('INSERT INTO pos_rejects(created_at,last_at,store_id,transaction_id,cart_code,pos_order_ref,point_code,amount,error_code,message,key_name,tries) VALUES(?,?,?,?,?,?,?,?,?,?,?,1)')
    .run(ts, ts, storeId, mine?.id || null, cart, ref, point, amount, errCode, cut(err.message, 340) + raw, cut(scope.name, 80));
}
/** Khóa API của Dsmart POS hết hạn hoặc bị thu hồi: mọi lần báo thanh toán của cửa hàng đều hỏng cùng lúc. Chỉ gọi khi khóa từng là khóa thật, và có trần, để không ai lấp đầy bảng. */
export function recordKeyReject(ctx, key, code, body) {
  if (ctx.db.prepare("SELECT COUNT(*) n FROM pos_rejects WHERE error_code = 'BAD_API_KEY' AND resolved_at IS NULL AND key_name = ?").get(cut(key.name, 80)).n >= SHOWN) return;
  recordReject(ctx, { name: key.name, storeId: key.store_id }, code, body, { code: 'BAD_API_KEY', message: `Khóa API "${key.name}" đã hết hạn hoặc bị thu hồi. Tạo khóa mới ở trang Tích hợp rồi nhờ Dsmart POS báo lại` });
}
/** Dsmart POS báo lại thành công cho cùng giỏ, cùng mã đơn: tự đóng các lần bị từ chối trước đó. */
export function settleRejects(ctx, code, ref) {
  ctx.db.prepare(`UPDATE pos_rejects SET resolved_at = ?, resolved_by = 'SYSTEM', resolve_note = 'Dsmart POS đã báo lại thành công' WHERE cart_code = ? AND pos_order_ref IN (?, '') AND error_code <> '${AUTO_KEEP}' AND resolved_at IS NULL`)
    .run(nowIso(), cut(code, 64).toUpperCase(), cut(ref, 64));
}

const qtyBy = (tx) => { const m = new Map(); for (const i of JSON.parse(tx.items_json)) m.set(String(i.sku), i); return m; };
function overlap(a, b) { const m = qtyBy(a); return JSON.parse(b.items_json).filter((i) => m.has(String(i.sku))).map((i) => i.name); }

/** sc: phạm vi chi nhánh (xem scopeOf trong routes/admin.js). */
export function listIssues(ctx, sc, names = {}) {
  const { db } = ctx;
  const since = new Date(Date.now() - ISSUE_DAYS * 86400_000).toISOString();
  const row = (t) => ({ transactionId: t.id, storeId: t.store_id, storeName: names[t.store_id] || t.store_id, code: t.cart_code, posOrderRef: t.pos_order_ref, total: t.total, posAmount: t.pos_amount, itemCount: t.item_count, cashier: t.pos_cashier });
  const w = sc.w('t.store_id');
  const paidRef = db.prepare("SELECT pos_order_ref FROM transactions WHERE id = ? AND status = 'paid'"); // giỏ đã được thu theo một đơn khác
  // Chưa xử lý thì còn hiện, dù đã quá 7 ngày: đây là tiền đã thu mà BRG chưa có.
  const rejects = db.prepare(`SELECT * FROM pos_rejects t WHERE ${w} AND t.resolved_at IS NULL ORDER BY t.last_at DESC LIMIT ${SHOWN}`).all(...sc.args)
    .map((r) => ({ id: r.id, at: r.created_at, lastAt: r.last_at, tries: r.tries, storeId: r.store_id, storeName: r.store_id ? names[r.store_id] || r.store_id : 'Chưa rõ chi nhánh', transactionId: r.transaction_id, code: r.cart_code, posOrderRef: r.pos_order_ref, amount: r.amount, error: r.error_code, message: r.message, paidRef: r.transaction_id ? paidRef.get(r.transaction_id)?.pos_order_ref ?? null : null }));
  const low = db.prepare(`SELECT t.* FROM transactions t WHERE ${w} AND ${LOW} AND ${open('low')} AND t.paid_at >= ? ORDER BY t.paid_at DESC LIMIT ${SHOWN}`).all(...sc.args, since)
    .map((t) => ({ ...row(t), at: t.paid_at, lessQty: t.less_qty }));
  const twice = new Map(db.prepare(`SELECT t.* FROM transactions t WHERE ${w} AND t.status = 'paid' AND t.pos_status = 'paid' AND ${open('double')} AND t.paid_at >= ?
      AND EXISTS (SELECT 1 FROM transactions p WHERE p.session_id = t.session_id AND p.status = 'paid' AND (p.paid_at < t.paid_at OR (p.paid_at = t.paid_at AND p.id < t.id))) ORDER BY t.paid_at DESC LIMIT ${SHOWN}`).all(...sc.args, since).map((t) => [t.id, t]));
  // Phần hàng chưa trả được tách sang phiên khác (root_id): các đơn của cả chuỗi phiên phải so với nhau.
  const group = db.prepare("SELECT t.* FROM transactions t WHERE t.session_id IN (SELECT id FROM scan_sessions WHERE id = ? OR root_id = ?) AND t.status = 'paid' ORDER BY t.paid_at");
  for (const { root_id: r } of db.prepare(`SELECT DISTINCT t.root_id FROM scan_sessions t WHERE ${w} AND t.root_id IS NOT NULL AND t.last_activity >= ?`).all(...sc.args, since)) {
    for (const t of group.all(r, r)) if (t.paid_at >= since && !(t.pos_acks || '').includes('double')) twice.set(t.id, t);
  }
  const sess = db.prepare('SELECT id, root_id FROM scan_sessions WHERE id = ?');
  const double = [...twice.values()].flatMap((t) => {
    const s = sess.get(t.session_id), root = s?.root_id || t.session_id;
    // Khác phiên: đơn tạo SAU khi đơn kia đã trả thì hàng đã trả được bỏ ra rồi, trùng tên hàng là khách quét thêm thật.
    const hits = group.all(root, root).filter((p) => p.id !== t.id && (p.paid_at < t.paid_at || (p.paid_at === t.paid_at && p.id < t.id)) && (p.session_id === t.session_id || t.created_at < p.paid_at))
      .map((p) => ({ p, same: overlap(p, t) })).filter((x) => x.same.length);
    if (!hits.length) return [];
    const items = [...new Set(hits.flatMap((x) => x.same))], join = (k) => hits.map((x) => x.p[k]).join(', ');
    return [{ ...row(t), at: t.paid_at, otherId: hits[0].p.id, otherCode: join('cart_code'), otherRef: join('pos_order_ref'), otherAmount: hits.reduce((a, x) => a + (x.p.pos_amount || 0), 0), items: items.slice(0, 5), sameCount: items.length }];
  }).sort((a, b) => b.at.localeCompare(a.at));
  const late = new Date(Date.now() - UNPAID_MINUTES * 60_000).toISOString();
  const unpaid = db.prepare(`SELECT t.* FROM transactions t WHERE ${w} AND t.pos_fetched_at >= ? AND t.pos_fetched_at <= ? AND t.status IN ('awaiting_counter','handed_off','cancelled') AND ${open('unpaid')}
      AND NOT EXISTS (SELECT 1 FROM transactions p WHERE p.session_id = t.session_id AND p.status IN ('paid','voided') AND p.paid_at >= t.pos_fetched_at) ORDER BY t.pos_fetched_at DESC LIMIT ${SHOWN}`).all(...sc.args, since, late)
    .map((t) => ({ ...row(t), at: t.pos_fetched_at, status: t.status, reason: t.status !== 'cancelled' ? 'waiting' : t.cancel_reason === 'expired' ? 'expired' : 'edited' }));
  const expired = db.prepare(`SELECT COUNT(*) n FROM transactions t WHERE ${w} AND t.status = 'cancelled' AND t.cancel_reason = 'expired' AND t.pos_fetched_at IS NULL AND t.created_at >= ?
      AND NOT EXISTS (SELECT 1 FROM transactions p WHERE p.session_id = t.session_id AND p.status IN ('paid','voided') AND p.created_at >= t.created_at)`).get(...sc.args, since).n;
  return { days: ISSUE_DAYS, rejects, double, low, unpaid, expired, counts: { rejects: rejects.length, double: double.length, low: low.length, unpaid: unpaid.length } };
}

/** Quản lý đánh dấu đã xử lý, bắt buộc ghi chú để còn dấu vết. */
export function resolveIssue(ctx, user, { kind, id, note } = {}) {
  const { db } = ctx;
  const text = cut(note, 300);
  if (!text) throw bad('NOTE_REQUIRED', 'Hãy ghi kết quả xử lý');
  const reject = kind === 'reject';
  if (!reject && !['low', 'double', 'unpaid'].includes(kind)) throw bad('BAD_KIND', 'Loại việc không hợp lệ');
  const r = reject ? (Number.isInteger(Number(id)) ? db.prepare('SELECT * FROM pos_rejects WHERE id = ?').get(Number(id)) : null) : db.prepare('SELECT * FROM transactions WHERE id = ?').get(String(id || ''));
  if (!r || (user.role === 'branch_admin' && r.store_id !== user.store_id)) throw notFound('ISSUE_NOT_FOUND', 'Không tìm thấy việc này');
  const ts = nowIso();
  db.transaction(() => {
    if (reject) db.prepare('UPDATE pos_rejects SET resolved_at = ?, resolved_by = ?, resolve_note = ? WHERE id = ? AND resolved_at IS NULL').run(ts, user.id, text, r.id);
    else db.prepare('UPDATE transactions SET pos_acks = ? WHERE id = ?').run([...new Set([...(r.pos_acks || '').split(','), kind])].filter(Boolean).join(','), r.id);
    audit(db, { storeId: r.store_id, actorType: 'admin', actorId: user.id, action: 'pos.issue_resolved', entity: 'transaction', entityId: reject ? r.transaction_id : r.id, data: { note: text, kind, ...(reject ? { code: r.cart_code, posOrderRef: r.pos_order_ref, amount: r.amount, error: r.error_code } : {}) } });
  })();
  return { ok: true };
}
