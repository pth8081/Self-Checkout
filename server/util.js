import crypto from 'node:crypto';
import { config } from './config.js';

export const nowIso = () => new Date().toISOString();
export const uuid = () => crypto.randomUUID();
export const randomCode = (n = 6) => {
  let s = '';
  while (s.length < n) s += crypto.randomInt(0, 10);
  return s;
};

/** Ngày theo giờ Việt Nam (YYYY-MM-DD) của một mốc thời gian ISO. */
export function localDate(iso = nowIso()) {
  const d = new Date(new Date(iso).getTime() + config.tzOffsetHours * 3600_000);
  return d.toISOString().slice(0, 10);
}

/** Ngày ghi nhận bill của một đơn (cột bill_at có thể NULL). */
export const billAt = (tx) => tx.bill_at || tx.paid_at;
/** Khoảng giờ UTC [từ, đến) của các ngày Việt Nam from..to. So trực tiếp với cột thời gian để CSDL dùng được chỉ mục (sqlLocalDate thì phải đọc cả bảng). */
export const dayRange = (from, to = from) => {
  const at = (d, add) => { const t = /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(`${d}T00:00:00.000Z`) : NaN; return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== d ? '' : new Date(t - config.tzOffsetHours * 3600_000 + add * 86400_000).toISOString(); };
  return [at(from, 0), at(to, 1)];
};
/** Điều kiện "ngày ghi nhận bill nằm trong khoảng" (bill_at, không có thì paid_at). Tham số: [...r, ...r] với r = dayRange(...). */
export const billBetween = (p = '') => `((${p}bill_at IS NULL AND ${p}paid_at >= ? AND ${p}paid_at < ?) OR (${p}bill_at >= ? AND ${p}bill_at < ?))`;
/** Biểu thức SQLite đổi cột thời gian UTC sang ngày giờ Việt Nam. */
export const sqlLocalDate = (col) => `date(${col}, '+${config.tzOffsetHours} hours')`;

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
export const bad = (code, message, extra) => new HttpError(400, code, message, extra);
export const notFound = (code = 'NOT_FOUND', message = 'Không tìm thấy') => new HttpError(404, code, message);
export const forbidden = (code = 'FORBIDDEN', message = 'Không có quyền thực hiện') => new HttpError(403, code, message);
export const conflict = (code, message, extra) => new HttpError(409, code, message, extra);
export const unauthorized = (code = 'UNAUTHORIZED', message = 'Cần đăng nhập') => new HttpError(401, code, message);

export const money = (n) => Math.round(Number(n) || 0);
export const normCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Email: kiểm tra độ dài trước, chỉ ký tự an toàn (không dấu phẩy, chấm phẩy, ngoặc, dấu nháy), regex chạy tuyến tính (không bị ReDoS). */
const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+$/;
export const isEmail = (s) => typeof s === 'string' && s.length >= 6 && s.length <= 120 && EMAIL_RE.test(s);
