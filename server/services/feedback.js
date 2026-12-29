// Khảo sát hài lòng sau thanh toán: khách trả lời một lần cho mỗi đơn, quản trị xem báo cáo theo chi nhánh và nhóm tuổi.
import { bad, conflict, localDate, nowIso, sqlLocalDate } from '../util.js';

/** Nhóm tuổi [mã lưu, nhãn hiển thị]. Phải khớp với AGES ở public/c/survey.js. */
export const AGE_GROUPS = [['10-24', '10–24'], ['25-39', '25–39'], ['40-54', '40–54'], ['55-65', '55–65'], ['65+', 'Trên 65']];
export const COMMENT_MAX = 500;
const LABEL = { ...Object.fromEntries(AGE_GROUPS), none: 'Không chọn' };
const COMMENTS_SHOWN = 200;

export const feedbackOf = (tx) => (tx.fb_at ? { satisfied: !!tx.fb_satisfied, ageGroup: tx.fb_age ? LABEL[tx.fb_age] || tx.fb_age : null, comment: tx.fb_comment || null, at: tx.fb_at } : null);

export function saveFeedback(ctx, tx, body = {}) {
  if (tx.status !== 'paid') throw conflict('NOT_PAID', 'Đơn hàng chưa thanh toán');
  if (typeof body?.satisfied !== 'boolean') throw bad('BAD_FEEDBACK', 'Hãy chọn Hài lòng hoặc Chưa hài lòng');
  const age = body.ageGroup || null;
  if (age !== null && !AGE_GROUPS.some(([k]) => k === age)) throw bad('BAD_AGE_GROUP', 'Nhóm tuổi không hợp lệ');
  if (body.comment != null && typeof body.comment !== 'string') throw bad('BAD_COMMENT', 'Nhận xét không hợp lệ');
  const comment = body.satisfied ? '' : (body.comment || '').trim();
  if (comment.length > COMMENT_MAX) throw bad('COMMENT_TOO_LONG', `Nhận xét tối đa ${COMMENT_MAX} ký tự`);
  // Mỗi đơn chỉ nhận một lần: điều kiện fb_at IS NULL chặn cả khi gửi lặp do bấm đúp hoặc gửi lại lúc mạng yếu.
  const r = ctx.db.prepare('UPDATE transactions SET fb_satisfied = ?, fb_age = ?, fb_comment = ?, fb_at = ? WHERE id = ? AND fb_at IS NULL')
    .run(body.satisfied ? 1 : 0, age, comment || null, nowIso(), tx.id);
  return { ok: true, already: r.changes === 0 };
}

/** Điều kiện lọc chung. Tính theo ngày ghi nhận bill (giờ Việt Nam) để số đánh giá và số đơn cùng một tập đơn. */
function filters(user, query) {
  const from = String(query.from || localDate(new Date(Date.now() - 6 * 86400_000).toISOString()));
  const to = String(query.to || localDate());
  const okDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
  if (!okDate(from) || !okDate(to) || from > to) throw bad('BAD_RANGE', 'Khoảng ngày không hợp lệ');
  if ((new Date(to) - new Date(from)) / 86400_000 > 92) throw bad('RANGE_TOO_LONG', 'Chọn tối đa 93 ngày');
  let storeId = null;
  if (user.role === 'branch_admin') storeId = user.store_id || '-'; // tài khoản chi nhánh chưa gắn chi nhánh: không thấy gì
  else if (query.storeId && query.storeId !== 'all') storeId = String(query.storeId).toUpperCase();
  const age = query.age && query.age !== 'all' ? String(query.age) : null;
  if (age && !LABEL[age]) throw bad('BAD_AGE_GROUP', 'Nhóm tuổi không hợp lệ');
  const day = sqlLocalDate('COALESCE(t.bill_at, t.paid_at)');
  const base = [`t.paid_at IS NOT NULL AND ${day} >= ? AND ${day} <= ?`], baseArgs = [from, to];
  if (storeId) { base.push('t.store_id = ?'); baseArgs.push(storeId); }
  const fb = [...base, 't.fb_at IS NOT NULL'], fbArgs = [...baseArgs];
  if (age === 'none') fb.push('t.fb_age IS NULL');
  else if (age) { fb.push('t.fb_age = ?'); fbArgs.push(age); }
  return { from, to, storeId, age, base: base.join(' AND '), baseArgs, fb: fb.join(' AND '), fbArgs };
}

export function feedbackReport(db, user, query) {
  const f = filters(user, query);
  const groups = db.prepare(`SELECT t.store_id, t.fb_satisfied, t.fb_age, COUNT(*) n, COUNT(t.fb_comment) c FROM transactions t WHERE ${f.fb} GROUP BY t.store_id, t.fb_satisfied, t.fb_age`).all(...f.fbArgs);
  const names = Object.fromEntries(db.prepare('SELECT id, name FROM stores').all().map((s) => [s.id, s.name]));
  const add = (map, key, g) => { const r = map.get(key) || { count: 0, satisfied: 0 }; r.count += g.n; if (g.fb_satisfied) r.satisfied += g.n; map.set(key, r); };
  const stores = new Map(), ages = new Map(), all = new Map();
  let comments = 0;
  for (const g of groups) { add(stores, g.store_id, g); add(ages, g.fb_age || 'none', g); add(all, 'all', g); comments += g.c; }
  const view = (r) => ({ count: r.count, satisfied: r.satisfied, unsatisfied: r.count - r.satisfied, rate: r.count ? r.satisfied / r.count : 0 });
  const t = view(all.get('all') || { count: 0, satisfied: 0 });
  // Lọc theo nhóm tuổi thì không tính được tỷ lệ đơn có đánh giá: đơn không đánh giá không biết tuổi khách.
  const orders = f.age ? null : db.prepare(`SELECT COUNT(*) n FROM transactions t WHERE ${f.base}`).get(...f.baseArgs).n;
  const rows = db.prepare(`SELECT t.id, t.store_id, t.fb_age, t.fb_comment, t.fb_at FROM transactions t WHERE ${f.fb} AND t.fb_comment IS NOT NULL ORDER BY t.fb_at DESC LIMIT ${COMMENTS_SHOWN}`).all(...f.fbArgs);
  return {
    from: f.from, to: f.to, storeId: f.storeId,
    ages: [...AGE_GROUPS.map(([id, label]) => ({ id, label })), { id: 'none', label: LABEL.none }],
    totals: { ...t, comments, orders, responseRate: orders ? t.count / orders : null },
    byStore: [...stores].map(([id, r]) => ({ storeId: id, name: names[id] || id, ...view(r) })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'vi')),
    byAge: [...AGE_GROUPS.map(([k]) => k), 'none'].filter((k) => ages.has(k)).map((k) => ({ id: k, label: LABEL[k], ...view(ages.get(k)) })),
    comments: rows.map((r) => ({ transactionId: r.id, storeName: names[r.store_id] || r.store_id, ageGroup: LABEL[r.fb_age || 'none'], comment: r.fb_comment, at: r.fb_at }))
  };
}

/** Ô CSV. Nhận xét do khách nhập: thêm dấu nháy đơn trước = + - @ để Excel không chạy như công thức. */
const cell = (v) => { let s = String(v ?? ''); if (/^\s*[=+\-@]/.test(s)) s = `'${s}`; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const vnTime = (iso) => new Date(Date.parse(iso) + 7 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');

export function feedbackCsv(db, user, query) {
  const f = filters(user, query);
  const rows = db.prepare(`SELECT t.id, s.name store_name, t.fb_satisfied, t.fb_age, t.fb_comment, t.fb_at FROM transactions t JOIN stores s ON s.id = t.store_id WHERE ${f.fb} ORDER BY t.fb_at DESC`).all(...f.fbArgs);
  const lines = [['Thời gian', 'Chi nhánh', 'Mã đơn', 'Đánh giá', 'Nhóm tuổi', 'Nhận xét']];
  for (const r of rows) lines.push([vnTime(r.fb_at), r.store_name, r.id, r.fb_satisfied ? 'Hài lòng' : 'Chưa hài lòng', LABEL[r.fb_age || 'none'], r.fb_comment]);
  return { filename: `danh-gia-${f.from}-${f.to}.csv`, csv: '\uFEFF' + lines.map((l) => l.map(cell).join(',')).join('\r\n') };
}
