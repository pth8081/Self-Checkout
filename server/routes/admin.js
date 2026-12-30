import crypto from 'node:crypto';
import { config } from '../config.js';
import { getSetting, setSetting } from '../db.js';
import { previewErase, eraseCustomer } from '../services/privacy.js';
import { readPoints, matchPoints, applyPoints } from '../services/points.js';
import { exportStores, readStores, planStores, applyStores, TEMPLATE_CSV } from '../services/stores-file.js';
import { priceConfig, savePriceConfig, callPriceApi } from '../services/price-api.js';
import { retentionConfig, validateRetention, runRetention, RETENTION_KEY, RETENTION_DEFAULTS } from '../services/retention.js';
import { publicSettings, saveSettings, SECURE_MODES, TLS_MODES, explainMailError } from '../services/mailer.js';
import { cartDiffOf } from '../services/bill.js';
import { HttpError, bad, notFound, forbidden, conflict, nowIso, localDate, billAt, sqlLocalDate, dayRange, money, normCode, unauthorized, isEmail } from '../util.js';
import { authenticate, sign, verify, hashSecret, verifySecret, checkLocked, recordFail, recordOk, isManager, cleanUsername, usernameTaken, securityPolicy, burnScrypt, checkTotp, sealTotp, revokeSessions } from '../auth.js';
import { newCaptcha, checkCaptcha } from '../services/captcha.js';
import { registrationOptions, verifyRegistration, authenticationOptions, verifyAuthentication } from '../services/webauthn.js';
import { verifyTotp, matchTotpStep, randomSecret, otpauthUri } from '../services/totp.js';
import { feedbackReport, feedbackCsv, feedbackOf } from '../services/feedback.js';
import { audit } from '../services/audit.js';
import { retryPendingInvoices } from '../services/invoice.js';
import { getStoreConfig, txView, txViews, voidTransaction, resolveHeld, shiftStats, markExited } from '../services/core.js';
import { priceStatus } from '../services/price-api.js';
import { limitsConfig, saveGlobal, saveStore } from '../services/limits.js';
import { storeQrPdf } from '../services/qr-pdf.js';
import { newKey, previewCart, claimCart, orderPaid, orderCancelled, orderStatus, posLinkConfig, savePosLinkConfig } from '../services/pos-api.js';
import { userView } from './staff.js';
import { registerGuides } from './guides.js';
import { listIssues, resolveIssue, amountDiffers, DIFFERS_SQL } from '../services/pos-issues.js';

const ROLES = ['chain_admin', 'branch_admin', 'cashier', 'gate', 'cashier_gate'];
const STAFF_ROLES = ['cashier', 'gate', 'cashier_gate'];
const PERMISSIONS = [
  { feature: 'Bật/tắt chi nhánh, tích hợp, cách thanh toán', chain_admin: true, branch_admin: false, cashier: false, gate: false },
  { feature: 'Báo cáo toàn chuỗi', chain_admin: true, branch_admin: false, cashier: false, gate: false },
  { feature: 'Báo cáo, ca, tỷ lệ kiểm tra của chi nhánh', chain_admin: true, branch_admin: true, cashier: false, gate: false },
  { feature: 'Hủy giao dịch, xử lý ca chờ quản lý', chain_admin: true, branch_admin: true, cashier: false, gate: false },
  { feature: 'Thu tiền', chain_admin: false, branch_admin: false, cashier: true, gate: false },
  { feature: 'Quét QR ra cổng, kiểm tra ngẫu nhiên', chain_admin: false, branch_admin: false, cashier: false, gate: true }
];

const rate = (v, name) => {
  const n = Number(v);
  if (!(n >= 0 && n <= 1)) throw bad('BAD_RATE', `${name} phải từ 0% đến 100%`);
  return n;
};

export default async function adminRoutes(app) {
  const ctx = app.ctx;
  const { db } = ctx;

  // ---------------- Đăng nhập ----------------
  // Mật khẩu + mã hình 4 số (captcha) + mã xác thực 2 bước, hoặc vân tay / khuôn mặt (passkey). Chính sách bật tắt ở trang Tài khoản.
  app.get('/captcha', async () => (securityPolicy(db).requireCaptcha ? { required: true, ...newCaptcha() } : { required: false }));
  const findAccount = (account) => db.prepare('SELECT * FROM staff WHERE (id = ? COLLATE NOCASE OR email = ? COLLATE NOCASE OR username = ? COLLATE NOCASE)').get(account, account, account);
  app.post('/login', async (req) => {
    const policy = securityPolicy(db);
    if (policy.requireCaptcha && !checkCaptcha(req.body?.captchaId, req.body?.captcha)) throw unauthorized('BAD_CAPTCHA', 'Mã xác thực 4 số chưa đúng');
    const account = String(req.body?.account || '').trim();
    const user = findAccount(account);
    const fail = () => unauthorized('BAD_LOGIN', 'Tài khoản hoặc mật khẩu chưa đúng');
    if (!user || !user.active || !user.pw_hash || !isManager(user)) { burnScrypt(); throw fail(); }
    checkLocked(user);
    if (!verifySecret(String(req.body?.password || ''), user.pw_hash)) { recordFail(db, user); throw fail(); }
    if (user.totp_secret) {
      if (req.body?.totp) { // gửi kèm mã trong cùng yêu cầu (dùng cho công cụ gọi API)
        if (!checkTotp(db, user, req.body.totp)) { recordFail(db, user); throw unauthorized('BAD_TOTP', 'Mã xác thực chưa đúng'); }
        return finishLogin(user, 'password', req);
      }
      return { totpRequired: true, stepToken: sign({ uid: user.id, kind: 'admin-totp' }, 5 / 60) };
    }
    if (policy.require2fa) {
      // Bắt buộc xác thực 2 bước: lần đầu đăng nhập phải thiết lập ngay. Mật khẩu đúng thì trả mã bí mật mới và một mã tạm (10 phút) để xác nhận.
      const secret = randomSecret();
      return { mfaSetup: true, secret, uri: otpauthUri(secret, user.email || user.username || user.id), confirmToken: sign({ uid: user.id, kind: 'admin-2fa', secret }, 10 / 60) };
    }
    return finishLogin(user, 'password', req);
  });
  const deviceOf = (req) => {
    const ua = String(req.headers['user-agent'] || '');
    const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Trình duyệt khác';
    const os = /Windows/.test(ua) ? 'Windows' : /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
    return { device: os ? `${browser} trên ${os}` : browser, ip: req.ip || '' };
  };
  const idleMs = () => Math.max(1, Number(process.env.ADMIN_SESSION_IDLE_MIN || 120)) * 60_000;
  /**
   * Hoàn tất đăng nhập. Chỉ một phiên tại một thời điểm: nếu tài khoản đang có phiên hoạt động ở thiết bị khác thì chưa cấp phiên mới,
   * trả `sessionConflict` kèm mã xác nhận (5 phút). Người dùng bấm đồng ý (POST /login/takeover) thì phiên mới được cấp và phiên cũ bị đăng xuất.
   */
  const finishLogin = (user, how = 'password', req = null, force = false) => {
    const policy = securityPolicy(db);
    const info = user.session_info ? JSON.parse(user.session_info) : null;
    const active = policy.singleSession && user.session_id && user.session_seen && Date.now() - Date.parse(user.session_seen) < idleMs();
    if (active && !force) {
      return { sessionConflict: true, takeoverToken: sign({ uid: user.id, kind: 'admin-takeover', how, n: crypto.randomBytes(6).toString('hex') }, 5 / 60),
        other: { device: info?.device || 'Thiết bị khác', ip: info?.ip || '', since: info?.at || null, lastSeen: user.session_seen } };
    }
    const sid = crypto.randomUUID();
    const here = req ? deviceOf(req) : { device: '', ip: '' };
    db.prepare('UPDATE staff SET session_id = ?, session_seen = ?, session_info = ? WHERE id = ?').run(sid, nowIso(), JSON.stringify({ ...here, at: nowIso() }), user.id);
    recordOk(db, user);
    audit(db, { storeId: user.store_id, actorType: 'admin', actorId: user.id, action: 'admin.login', data: { how, replaced: !!active ? (info?.device || true) : undefined } });
    return { token: sign({ uid: user.id, kind: 'admin', sid }, 8), user: userView(user) };
  };
  const spentTakeover = new Set();
  app.post('/login/takeover', async (req) => {
    const p = verify(String(req.body?.takeoverToken || ''));
    if (!p || p.kind !== 'admin-takeover' || spentTakeover.has(p.n)) throw unauthorized('EXPIRED', 'Phiên xác nhận đã hết hạn, hãy đăng nhập lại');
    const user = db.prepare('SELECT * FROM staff WHERE id = ?').get(p.uid);
    if (!user || !user.active || !isManager(user)) throw unauthorized();
    spentTakeover.add(p.n); setTimeout(() => spentTakeover.delete(p.n), 6 * 60_000).unref?.();
    return finishLogin(user, p.how, req, true);
  });
  app.post('/logout', async (req) => {
    // Đăng xuất chủ động: xóa phiên nếu đúng là phiên đang dùng (không báo lỗi khi token hết hạn).
    const p = verify(String((req.headers.authorization || '').replace(/^Bearer /, '')));
    if (p?.kind === 'admin') revokeSessions(db, p.uid); // thu hồi cả khi chính sách một phiên đang tắt
    return { ok: true };
  });
  // Bước 2 khi tài khoản đã bật xác thực 2 bước: nhập mã 6 số từ app.
  app.post('/login/totp', async (req) => {
    const p = verify(String(req.body?.stepToken || ''));
    if (!p || p.kind !== 'admin-totp') throw unauthorized('EXPIRED', 'Phiên đăng nhập đã hết hạn, hãy đăng nhập lại');
    const user = db.prepare('SELECT * FROM staff WHERE id = ?').get(p.uid);
    if (!user || !user.active || !isManager(user) || !user.totp_secret) throw unauthorized();
    checkLocked(user);
    if (!checkTotp(db, user, String(req.body?.code || ''))) { recordFail(db, user); throw unauthorized('BAD_TOTP', 'Mã xác thực chưa đúng'); }
    return finishLogin(db.prepare('SELECT * FROM staff WHERE id = ?').get(user.id), 'password', req);
  });
  // Bước 2 của lần thiết lập xác thực 2 bước đầu tiên: nhập mã 6 số từ app để xác nhận, rồi mới được vào.
  app.post('/login/2fa-confirm', async (req) => {
    const p = verify(String(req.body?.confirmToken || ''));
    if (!p || p.kind !== 'admin-2fa' || !p.secret) throw unauthorized('EXPIRED', 'Phiên thiết lập đã hết hạn, hãy đăng nhập lại');
    const user = db.prepare('SELECT * FROM staff WHERE id = ?').get(p.uid);
    if (!user || !user.active || !isManager(user)) throw unauthorized();
    checkLocked(user);
    if (user.totp_secret) throw conflict('ALREADY_2FA', 'Tài khoản đã bật xác thực 2 bước, hãy đăng nhập lại');
    if (!verifyTotp(p.secret, String(req.body?.code || ''))) { recordFail(db, user); throw unauthorized('BAD_TOTP', 'Mã xác thực chưa đúng'); }
    db.prepare('UPDATE staff SET totp_secret = ?, totp_last = ? WHERE id = ?').run(sealTotp(p.secret), matchTotpStep(p.secret, req.body?.code) ?? null, user.id);
    audit(db, { storeId: user.store_id, actorType: 'admin', actorId: user.id, action: 'user.totp_on', entity: 'user', entityId: user.id, data: { firstLogin: true } });
    return finishLogin(db.prepare('SELECT * FROM staff WHERE id = ?').get(user.id), 'password', req);
  });
  // Đăng nhập bằng vân tay / khuôn mặt: không cần mật khẩu, mã hình và mã 2 bước vì thiết bị đã xác minh người dùng bằng khóa riêng.
  const passkeyErr = (e) => (e.code === 'NO_ORIGIN' ? bad('NO_ORIGIN', e.message) : unauthorized('BAD_PASSKEY', e.message || 'Đăng nhập bằng thiết bị không thành công'));
  app.post('/login/passkey/options', async (req) => {
    try {
      const u = req.body?.account ? findAccount(String(req.body.account).trim()) : null;
      const ids = u && u.active ? db.prepare('SELECT credential_id FROM passkeys WHERE staff_id = ?').all(u.id).map((r) => r.credential_id) : [];
      return authenticationOptions(req, ids);
    } catch (e) { throw passkeyErr(e); }
  });
  app.post('/login/passkey', async (req) => {
    let rec;
    try { rec = verifyAuthentication(req, req.body, (h) => db.prepare('SELECT * FROM passkeys WHERE id = ?').get(h)); } catch (e) { throw passkeyErr(e); }
    const user = db.prepare('SELECT * FROM staff WHERE id = ?').get(rec.record.staff_id);
    if (!user || !user.active || !isManager(user)) throw unauthorized('BAD_PASSKEY', 'Tài khoản đã bị khóa hoặc không còn quyền quản trị');
    db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(rec.counter, nowIso(), rec.record.id);
    return finishLogin(user, 'passkey', req);
  });

  app.register(async (s) => {
    s.addHook('preHandler', authenticate(db, 'admin'));

    /**
     * Thao tác nhạy cảm (tạo quản trị, cấp/thu hồi khóa POS, đặt lại mật khẩu người khác, đổi cấu hình tích hợp, đổi chính sách bảo mật) phải nhập lại mật khẩu của chính người đang làm,
     * để một phiên bị đánh cắp (máy để quên đăng nhập, token lộ) không đủ để chiếm quyền. Gửi trong header X-Reauth; giao diện tự hỏi mật khẩu rồi gửi lại.
     */
    const reauth = (req) => {
      if (!securityPolicy(db).requireReauth) return;
      const u = db.prepare('SELECT * FROM staff WHERE id = ?').get(req.user.id);
      const given = String(req.headers['x-reauth'] || '');
      if (!given || !u?.pw_hash) throw new HttpError(403, 'REAUTH_REQUIRED', 'Nhập lại mật khẩu của bạn để xác nhận thao tác này');
      checkLocked(u);
      if (!verifySecret(given, u.pw_hash)) { recordFail(db, u); throw new HttpError(403, 'REAUTH_REQUIRED', 'Mật khẩu chưa đúng'); }
    };
    const chainOnly = (req) => { if (req.user.role !== 'chain_admin') throw forbidden('CHAIN_ONLY', 'Chỉ quản trị chuỗi mới thực hiện được'); };
    /** Chi nhánh đang xem: quản trị chi nhánh bị khóa ở chi nhánh của mình. */
    const storeOf = (req) => {
      if (req.user.role === 'branch_admin' && !req.user.store_id) throw forbidden('NO_STORE', 'Tài khoản chưa gắn chi nhánh');
      const id = req.user.role === 'branch_admin' ? req.user.store_id : String(req.query?.storeId || req.body?.storeId || '').toUpperCase();
      if (!id) throw bad('STORE_REQUIRED', 'Chọn chi nhánh');
      getStoreConfig(db, id);
      return id;
    };
    const oneStore = (id) => ({ all: false, id, args: [id], w: (col = 'store_id') => `${col} = ?` });
    /** Phạm vi xem: một chi nhánh, hoặc storeId=all là toàn chuỗi (chỉ quản trị chuỗi; quản trị chi nhánh luôn bị khóa ở chi nhánh của mình). Chỉ dùng cho các API chỉ đọc. */
    const scopeOf = (req) => {
      if (req.user.role === 'chain_admin' && String(req.query?.storeId || '').toLowerCase() === 'all') return { all: true, id: null, args: [], w: () => '1=1' };
      return oneStore(storeOf(req));
    };
    const allStores = () => db.prepare('SELECT * FROM stores ORDER BY name').all();
    /** Số liệu gộp theo chi nhánh bằng MỘT truy vấn GROUP BY store_id (toàn chuỗi có thể vài chục chi nhánh, trang Hôm nay lại tự tải mỗi 10 giây). */
    const byStoreId = (sql, ...a) => Object.fromEntries(db.prepare(sql).all(...a).map((r) => [r.store_id, r]));
    const storeNames = () => Object.fromEntries(allStores().map((x) => [x.id, x.name]));
    const txScoped = (req) => {
      const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(req.params.id);
      if (!tx || (req.user.role === 'branch_admin' && tx.store_id !== req.user.store_id)) throw notFound('TX_NOT_FOUND', 'Không tìm thấy giao dịch');
      return tx;
    };

    registerGuides(s);

    s.get('/me', async (req) => ({
      user: userView(req.user), permissions: PERMISSIONS,
      stores: db.prepare('SELECT id, name, enabled FROM stores ORDER BY name').all()
        .filter((x) => req.user.role === 'chain_admin' || x.id === req.user.store_id).map((x) => ({ ...x, enabled: !!x.enabled }))
    }));

    // ---------------- Thống kê dùng chung ----------------
    const dayStats = (storeId, date) => {
      const w = storeId ? 'AND p.store_id = ?' : '';
      const r = dayRange(date);
      const a = storeId ? [...r, storeId] : r;
      const p = db.prepare(`SELECT COUNT(DISTINCT CASE WHEN kind='main' THEN transaction_id END) tx, COALESCE(SUM(amount),0) revenue,
        COALESCE(SUM(CASE WHEN method='cash' THEN amount END),0) cash, COALESCE(SUM(CASE WHEN method='qr_transfer' THEN amount END),0) transfer,
        COALESCE(SUM(CASE WHEN method NOT IN ('cash','qr_transfer') THEN amount END),0) other
        FROM payments p WHERE voided_at IS NULL AND collected_at >= ? AND collected_at < ? ${w}`).get(...a);
      const w2 = storeId ? 'AND store_id = ?' : '';
      const c = db.prepare(`SELECT COUNT(*) checks, COALESCE(SUM(CASE WHEN result='mismatch' THEN 1 ELSE 0 END),0) mismatches FROM exit_checks WHERE created_at >= ? AND created_at < ? ${w2}`).get(...a);
      // Hàng thu ngân thêm ở quầy so với giỏ khách quét (khách lấy mà chưa quét) và khách bớt
      const x = db.prepare(`SELECT COUNT(CASE WHEN extra_qty > 0 THEN 1 END) extraTx, COALESCE(SUM(extra_qty),0) extraQty, COALESCE(SUM(extra_value),0) extraValue, COUNT(CASE WHEN less_qty > 0 THEN 1 END) lessTx,
        COUNT(CASE WHEN pos_bill_json IS NOT NULL THEN 1 END) lineTx
        FROM (SELECT extra_qty, extra_value, less_qty, pos_bill_json FROM transactions WHERE status = 'paid' AND paid_at >= ? AND paid_at < ? AND bill_at IS NULL ${w2}
          UNION ALL SELECT extra_qty, extra_value, less_qty, pos_bill_json FROM transactions WHERE status = 'paid' AND bill_at >= ? AND bill_at < ? ${w2}) t`).get(...a, ...a);
      return { ...p, checks: c.checks, mismatches: c.mismatches, extraTx: x.extraTx, extraQty: x.extraQty, extraValue: x.extraValue, lessTx: x.lessTx, lineTx: x.lineTx }; // lineTx: số đơn Dsmart POS có gửi danh sách hàng, chỉ các đơn này mới biết có hàng thêm hay không
    };
    /** Khóa API còn dùng được ở chi nhánh (khóa riêng của chi nhánh hoặc khóa toàn chuỗi). */
    const usableKeys = (storeId) => db.prepare('SELECT last_used_at, expires_at FROM integration_keys WHERE active = 1 AND (expires_at IS NULL OR expires_at > ?) AND (store_id IS NULL OR store_id = ?)').all(nowIso(), storeId);
    const needKey = (storeId) => {
      if (!usableKeys(storeId).length) throw conflict('NO_POS_KEY', 'Chưa có khóa API cho Dsmart POS dùng được ở chi nhánh này. Hãy tạo khóa ở mục Tích hợp trước');
    };
    /** Chi nhánh đang bật giỏ QR mà không có khóa, hoặc khóa đang dùng sắp hết hạn trong khi Dsmart POS chưa chuyển sang khóa mới. */
    const keyWarnings = () => {
      const missing = [], expiring = [];
      for (const st of db.prepare("SELECT s.id, s.name FROM stores s JOIN store_config c ON c.store_id = s.id WHERE s.enabled = 1 AND c.checkout_mode = 'basket' ORDER BY s.name").all()) {
        const ks = usableKeys(st.id);
        if (!ks.length) { missing.push(st); continue; }
        const ends = ks.filter((k) => k.expires_at).map((k) => k.expires_at).sort();
        if (ends.length && !ks.some((k) => !k.expires_at && k.last_used_at)) expiring.push({ ...st, at: ends.at(-1) });
      }
      return { missing, expiring };
    };
    const lagMinutes = (storeId) => {
      const t = ctx.pos.lastSync(storeId);
      return t ? Math.max(0, Math.round((Date.now() - new Date(t).getTime()) / 60000)) : null;
    };

    // ---------------- A01 Tổng quan chuỗi ----------------
    s.get('/overview', async (req) => {
      chainOnly(req);
      const date = String(req.query.date || localDate());
      const total = dayStats(null, date);
      const days = [];
      for (let i = 6; i >= 0; i--) {
        const d = localDate(new Date(new Date(`${date}T12:00:00Z`).getTime() - i * 86400_000).toISOString());
        days.push({ date: d, revenue: d === date ? total.revenue : dayStats(null, d).revenue });
      }
      const stores = db.prepare('SELECT s.*, c.pos_stale_minutes stale, c.checkout_mode mode FROM stores s JOIN store_config c ON c.store_id = s.id ORDER BY s.name').all().map((st) => {
        const d = dayStats(st.id, date); const lag = lagMinutes(st.id);
        // Chi nhánh dùng giỏ QR không đồng bộ cả danh mục từ Dsmart POS (giá tra từng mặt hàng qua API giá) nên "lần đồng bộ cuối" không có ý nghĩa: không cảnh báo chậm.
        return { id: st.id, name: st.name, enabled: !!st.enabled, tx: d.tx, revenue: d.revenue,
          mismatchRate: d.tx ? d.mismatches / d.tx : null, posLagMinutes: lag, posStale: st.mode !== 'basket' && lag != null && lag > st.stale, staleLimit: st.stale };
      });
      const enabled = stores.filter((x) => x.enabled).length;
      return {
        date,
        tiles: { transactions: total.tx, revenue: total.revenue, extraTx: total.extraTx, lineTx: total.lineTx, mismatchRate: total.tx ? total.mismatches / total.tx : 0, enabledStores: enabled, totalStores: stores.length },
        revenue7: days, stores,
        alerts: {
          priceApi: priceStatus(ctx),
          posKeys: keyWarnings(),
          stalePos: stores.filter((x) => x.enabled && x.posStale).map((x) => ({ id: x.id, name: x.name, lag: x.posLagMinutes, limit: x.staleLimit })),
          pendingInvoices: db.prepare(`SELECT COUNT(*) n FROM invoices WHERE status='pending'`).get().n,
          posIssues: listIssues(ctx, { args: [], w: () => '1=1' }).counts,
          held: db.prepare(`SELECT COUNT(*) n FROM transactions WHERE exit_status='held'`).get().n
        }
      };
    });

    // ---------------- A02/A03 Chi nhánh & cấu hình ----------------
    const storeRow = (st) => {
      const c = db.prepare('SELECT * FROM store_config WHERE store_id = ?').get(st.id);
      return {
        id: st.id, name: st.name, address: st.address, enabled: !!st.enabled, posCode: st.pos_code,
        config: { payCash: !!c.pay_cash, payQr: !!c.pay_qr, payOnline: !!c.pay_online, qrProvider: c.qr_provider,
          randomCheckRate: c.random_check_rate, rateFirstTime: c.rate_first_time, rateHighValue: c.rate_high_value, highValueThreshold: c.high_value_threshold,
          bank: { bin: c.bank_bin, name: c.bank_name, account: c.bank_account, holder: c.bank_holder }, posStaleMinutes: c.pos_stale_minutes,
          paymentSource: c.payment_source, guardCheck: !!c.guard_check, checkoutMode: c.checkout_mode }
      };
    };
    s.get('/stores', async (req) => ({
      stores: db.prepare('SELECT * FROM stores ORDER BY name').all().filter((x) => req.user.role === 'chain_admin' || x.id === req.user.store_id).map(storeRow)
    }));
    // Mã điểm: mã của chi nhánh trong hệ thống giá/POS, để BRG gọi đúng cửa hàng.
    const cleanPosCode = (v, selfId) => {
      const c = String(v ?? '').trim();
      if (!c) return '';
      if (!/^[A-Za-z0-9_.\-/]{1,40}$/.test(c)) throw bad('BAD_POS_CODE', 'Mã điểm gồm chữ, số, dấu - _ . / tối đa 40 ký tự');
      const dup = db.prepare('SELECT id FROM stores WHERE lower(pos_code) = lower(?) AND id <> ?').get(c, selfId || '');
      if (dup) throw conflict('DUPLICATE_POS_CODE', `Mã điểm này đã gán cho chi nhánh ${dup.id}`);
      return c;
    };
    // Nhập, xuất, file mẫu danh sách chi nhánh (CSV). Chỉ quản trị chuỗi.
    s.get('/stores/export', async (req) => { chainOnly(req); return { filename: `chi-nhanh-${localDate()}.csv`, csv: exportStores(db) }; });
    // Xuất PDF mã QR vào chi nhánh (có tên chi nhánh bên dưới). layout=page (mỗi chi nhánh một trang A4) hoặc grid (6 mã mỗi trang); ids=A,B,C (bỏ trống = tất cả).
    s.get('/stores/qr.pdf', async (req, reply) => {
      const layout = req.query?.layout === 'grid' ? 'grid' : 'page';
      if (req.user.role === 'branch_admin' && !req.user.store_id) throw forbidden('NO_STORE', 'Tài khoản chưa gắn chi nhánh');
      let rows = db.prepare('SELECT id, name FROM stores ORDER BY name').all();
      if (req.user.role === 'branch_admin') rows = rows.filter((r) => r.id === req.user.store_id); // quản trị chi nhánh chỉ xuất chi nhánh của mình
      const ids = String(req.query?.ids || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
      if (ids.length > 500) throw bad('TOO_MANY', 'Chọn tối đa 500 chi nhánh một lần');
      if (ids.length) { const set = new Set(ids); rows = rows.filter((r) => set.has(r.id)); }
      if (!rows.length) throw notFound('NO_STORE', 'Không có chi nhánh nào để xuất');
      if (rows.length > 500) throw bad('TOO_MANY', 'Một file PDF tối đa 500 chi nhánh, hãy chọn bớt'); // pdfkit chạy đồng bộ: giới hạn để không chặn máy chủ
      const origin = config.publicUrl || `${req.protocol}://${req.headers.host}`;
      const buf = await storeQrPdf(rows, { layout, origin });
      reply.header('Content-Type', 'application/pdf').header('Cache-Control', 'no-store')
        .header('Content-Disposition', `attachment; filename="ma-qr-code-${rows.length === 1 ? `${rows[0].id}-` : ''}${localDate()}.pdf"`);
      return reply.send(buf);
    });
    s.get('/stores/template', async (req) => { chainOnly(req); return { filename: 'chi-nhanh-mau.csv', csv: TEMPLATE_CSV }; });
    const storesFile = (req) => {
      const text = String(req.body?.text ?? '');
      if (text.length > 2_000_000) throw bad('FILE_TOO_BIG', 'File quá lớn');
      const parsed = readStores(text);
      if (parsed.error) throw bad('BAD_FILE', parsed.error);
      return parsed;
    };
    s.post('/stores/import/preview', async (req) => { chainOnly(req); return planStores(db, storesFile(req)); });
    s.post('/stores/import/apply', async (req) => {
      chainOnly(req);
      reauth(req);
      const r = applyStores(db, storesFile(req), audit, req.user.id);
      audit(db, { actorType: 'admin', actorId: req.user.id, action: 'stores.imported', entity: 'store', entityId: 'file', data: { created: r.created, updated: r.updated } });
      return r;
    });
    s.post('/stores', async (req) => {
      chainOnly(req);
      const id = String(req.body?.id || '').trim().toUpperCase();
      const name = String(req.body?.name || '').trim();
      if (!/^[A-Z0-9]{1,6}$/.test(id)) throw bad('BAD_ID', 'Mã chi nhánh gồm 1–6 chữ hoa hoặc số');
      if (id === 'ALL') throw bad('BAD_ID', 'Mã ALL dành riêng cho lựa chọn Toàn chuỗi, hãy dùng mã khác');
      if (!name) throw bad('NAME_REQUIRED', 'Nhập tên chi nhánh');
      if (db.prepare('SELECT 1 FROM stores WHERE id = ?').get(id)) throw conflict('DUPLICATE', 'Mã chi nhánh đã tồn tại');
      const posCode = cleanPosCode(req.body?.posCode, id);
      db.transaction(() => {
        db.prepare('INSERT INTO stores(id,name,address,enabled,created_at,pos_code) VALUES(?,?,?,0,?,?)').run(id, name, String(req.body?.address || ''), nowIso(), posCode);
        db.prepare('INSERT INTO store_config(store_id) VALUES(?)').run(id);
        audit(db, { storeId: id, actorType: 'admin', actorId: req.user.id, action: 'store.created', entity: 'store', entityId: id });
      })();
      return { store: storeRow(db.prepare('SELECT * FROM stores WHERE id = ?').get(id)) };
    });
    s.put('/stores/:id', async (req) => {
      const id = String(req.params.id).toUpperCase();
      const st = db.prepare('SELECT * FROM stores WHERE id = ?').get(id);
      if (!st) throw notFound('STORE_NOT_FOUND', 'Không tìm thấy chi nhánh');
      if (req.user.role === 'branch_admin' && id !== req.user.store_id) throw forbidden();
      const b = req.body || {};
      if (b.enabled !== undefined || b.posCode !== undefined) chainOnly(req);
      const posCode = b.posCode === undefined ? st.pos_code : cleanPosCode(b.posCode, id);
      if (b.posCode !== undefined && posCode && posCode !== st.pos_code && db.prepare('SELECT 1 FROM price_points LIMIT 1').get() && !db.prepare('SELECT 1 FROM price_points WHERE lower(ma_diem) = lower(?)').get(posCode)) throw conflict('POS_CODE_NOT_IN_LIST', 'Mã điểm này không có trong danh sách mã điểm đã nhập từ file. Kiểm tra lại, hoặc nhập lại file ở trang Tích hợp');
      if (!posCode && st.enabled && (b.enabled === undefined || b.enabled) && db.prepare("SELECT 1 FROM store_config WHERE store_id = ? AND checkout_mode = 'basket'").get(id)) throw conflict('NO_POS_CODE', 'Chi nhánh đang bật nên không được xóa Mã điểm. Hãy tắt chi nhánh trước');
      if (b.enabled === true) {
        const c = db.prepare('SELECT * FROM store_config WHERE store_id = ?').get(id);
        if (c.checkout_mode !== 'basket' && c.payment_source !== 'pos' && !c.pay_cash && !(c.pay_qr && c.bank_bin && c.bank_account)) throw conflict('NO_PAYMENT', 'Hãy bật ít nhất một cách thanh toán dùng được trước khi bật chi nhánh');
        if (!priceConfig(db).enabled && !db.prepare('SELECT 1 FROM product_cache WHERE store_id = ? LIMIT 1').get(id)) throw conflict('NO_PRODUCTS', 'Chi nhánh chưa có dữ liệu sản phẩm, hãy đồng bộ Dsmart POS trước');
        if (c.checkout_mode === 'basket' && !posCode) throw conflict('NO_POS_CODE', 'Hãy nhập Mã điểm của chi nhánh (mã trong hệ thống giá và Dsmart POS) trước khi bật');
        if (c.checkout_mode === 'basket' && !st.enabled) needKey(id);
      }
      const nm = b.name === undefined ? st.name : String(b.name).trim();
      if (typeof b.name !== 'undefined' && (typeof b.name !== 'string' || !nm || nm.length > 80 || /[<>"]/.test(nm))) throw bad('BAD_NAME', 'Tên chi nhánh tối đa 80 ký tự, không chứa < > "');
      if (b.address !== undefined && (typeof b.address !== 'string' || b.address.length > 200)) throw bad('BAD_ADDRESS', 'Địa chỉ tối đa 200 ký tự');
      const enabled = b.enabled === undefined ? st.enabled : (b.enabled ? 1 : 0);
      if (enabled !== st.enabled || (posCode || '') !== (st.pos_code || '')) reauth(req); // bật, tắt chi nhánh hoặc đổi Mã điểm ảnh hưởng ngay tới việc thu tiền
      db.prepare('UPDATE stores SET name = ?, address = ?, enabled = ?, pos_code = ? WHERE id = ?').run(nm, b.address ?? st.address, enabled, posCode, id);
      const old = { name: st.name, address: st.address, enabled: !!st.enabled, posCode: st.pos_code || '' };
      const now = { name: nm, address: b.address ?? st.address, enabled: !!enabled, posCode: posCode || '' };
      const diff = Object.keys(now).filter((k) => now[k] !== old[k]);
      const pick = (o) => Object.fromEntries(diff.map((k) => [k, o[k]]));
      audit(db, { storeId: id, actorType: 'admin', actorId: req.user.id, action: 'store.updated', entity: 'store', entityId: id, data: { ...pick(now), before: pick(old) } });
      return { store: storeRow(db.prepare('SELECT * FROM stores WHERE id = ?').get(id)) };
    });
    s.put('/stores/:id/config', async (req) => {
      const id = String(req.params.id).toUpperCase();
      getStoreConfig(db, id);
      const b = req.body || {};
      const branchFields = ['randomCheckRate', 'rateFirstTime', 'rateHighValue', 'highValueThreshold'];
      if (req.user.role === 'branch_admin') {
        if (id !== req.user.store_id) throw forbidden();
        if (Object.keys(b).some((k) => !branchFields.includes(k))) throw forbidden('CHAIN_ONLY', 'Quản trị chi nhánh chỉ đổi được tỷ lệ kiểm tra ngẫu nhiên');
      }
      if (b.bank !== undefined) reauth(req); // đổi tài khoản nhận tiền QR
      const cur = db.prepare('SELECT * FROM store_config WHERE store_id = ?').get(id);
      const n = { ...cur };
      if (b.payCash !== undefined) n.pay_cash = b.payCash ? 1 : 0;
      if (b.payQr !== undefined) n.pay_qr = b.payQr ? 1 : 0;
      if (b.payOnline) throw bad('NOT_AVAILABLE', 'Thanh toán online chưa được tích hợp nên chưa bật được');
      if (b.qrProvider !== undefined) {
        if (b.qrProvider !== 'self') throw bad('NOT_CONFIGURED', 'QR từ nhà cung cấp chưa được cấu hình nên chưa chọn được');
        n.qr_provider = 'self';
      }
      if (b.randomCheckRate !== undefined) n.random_check_rate = rate(b.randomCheckRate, 'Tỷ lệ kiểm tra mặc định');
      if (b.rateFirstTime !== undefined) n.rate_first_time = rate(b.rateFirstTime, 'Tỷ lệ khách lần đầu');
      if (b.rateHighValue !== undefined) n.rate_high_value = rate(b.rateHighValue, 'Tỷ lệ giỏ giá trị cao');
      if (b.highValueThreshold !== undefined) {
        const t = money(b.highValueThreshold);
        if (!(t >= 0)) throw bad('BAD_AMOUNT', 'Ngưỡng giá trị không hợp lệ');
        n.high_value_threshold = t;
      }
      if (b.posStaleMinutes !== undefined) {
        const m = Math.floor(Number(b.posStaleMinutes));
        if (!(m >= 1 && m <= 1440)) throw bad('BAD_STALE', 'Ngưỡng cảnh báo từ 1 đến 1440 phút');
        n.pos_stale_minutes = m;
      }
      if (b.paymentSource !== undefined) {
        if (!['manual', 'pos'].includes(b.paymentSource)) throw bad('BAD_SOURCE', 'Nguồn thu tiền chỉ có manual hoặc pos');
        if (b.paymentSource === 'pos') needKey(id);
        if (b.paymentSource !== cur.payment_source) {
          const pend = db.prepare(`SELECT COUNT(*) n FROM transactions WHERE store_id = ? AND status = 'awaiting_counter'`).get(id).n;
          if (pend) throw conflict('CARTS_PENDING', `Còn ${pend} giỏ đang chờ thu. Hãy thu hoặc hủy hết rồi mới đổi cách thu tiền`);
        }
        n.payment_source = b.paymentSource;
      }
      if (b.guardCheck !== undefined) n.guard_check = b.guardCheck ? 1 : 0;
      if (b.checkoutMode !== undefined) {
        if (!['basket', 'classic'].includes(b.checkoutMode)) throw bad('BAD_MODE', 'Chế độ chỉ có basket hoặc classic');
        if (b.checkoutMode !== cur.checkout_mode) {
          const pend = db.prepare(`SELECT COUNT(*) n FROM transactions WHERE store_id = ? AND status = 'awaiting_counter'`).get(id).n;
          if (pend) throw conflict('CARTS_PENDING', `Còn ${pend} giỏ đang chờ. Hãy xử lý hết rồi mới đổi chế độ`);
          if (b.checkoutMode === 'basket' && db.prepare('SELECT enabled FROM stores WHERE id = ?').get(id).enabled) needKey(id); // chi nhánh đang tắt thì kiểm tra khi bật
        }
        n.checkout_mode = b.checkoutMode;
      }
      if (b.bank) {
        const k = b.bank;
        if (k.bin !== undefined && k.bin !== '' && !/^\d{6}$/.test(k.bin)) throw bad('BAD_BIN', 'Mã ngân hàng (BIN) gồm 6 chữ số');
        if (k.account !== undefined && k.account !== '' && !/^\d{4,19}$/.test(k.account)) throw bad('BAD_ACCOUNT', 'Số tài khoản gồm 4–19 chữ số');
        n.bank_bin = k.bin ?? cur.bank_bin; n.bank_name = k.name ?? cur.bank_name; n.bank_account = k.account ?? cur.bank_account; n.bank_holder = k.holder ?? cur.bank_holder;
      }
      if (n.pay_qr && (!n.bank_bin || !n.bank_account) && b.payQr) throw bad('BANK_REQUIRED', 'Nhập ngân hàng và số tài khoản nhận trước khi bật chuyển khoản QR');
      db.prepare(`UPDATE store_config SET pay_cash=?,pay_qr=?,pay_online=0,qr_provider=?,random_check_rate=?,rate_first_time=?,rate_high_value=?,
        high_value_threshold=?,bank_bin=?,bank_name=?,bank_account=?,bank_holder=?,pos_stale_minutes=?,payment_source=?,guard_check=?,checkout_mode=? WHERE store_id=?`)
        .run(n.pay_cash, n.pay_qr, n.qr_provider, n.random_check_rate, n.rate_first_time, n.rate_high_value, n.high_value_threshold,
          n.bank_bin, n.bank_name, n.bank_account, n.bank_holder, n.pos_stale_minutes, n.payment_source, n.guard_check, n.checkout_mode, id);
      // Tắt bước bảo vệ: những khách đã thanh toán mà chưa ra cổng coi như đã ra (không còn ai quét QR).
      if (cur.guard_check && !n.guard_check) {
        for (const t of db.prepare(`SELECT * FROM transactions WHERE store_id = ? AND status = 'paid' AND exit_status != 'exited'`).all(id)) markExited(db, t, { id: 'SYSTEM' }, 'Tắt bước bảo vệ');
      }
      const COLS = { payCash: 'pay_cash', payQr: 'pay_qr', randomCheckRate: 'random_check_rate', rateFirstTime: 'rate_first_time', rateHighValue: 'rate_high_value', highValueThreshold: 'high_value_threshold',
        posStaleMinutes: 'pos_stale_minutes', paymentSource: 'payment_source', guardCheck: 'guard_check', checkoutMode: 'checkout_mode' };
      const before = Object.fromEntries(Object.keys(b).filter((k) => COLS[k]).map((k) => [k, typeof b[k] === 'boolean' ? !!cur[COLS[k]] : cur[COLS[k]]]));
      if (b.bank) before.bank = { bin: cur.bank_bin, name: cur.bank_name, account: cur.bank_account, holder: cur.bank_holder };
      audit(db, { storeId: id, actorType: 'admin', actorId: req.user.id, action: 'store.config_updated', entity: 'store', entityId: id, data: { ...b, before } });
      return { store: storeRow(db.prepare('SELECT * FROM stores WHERE id = ?').get(id)) };
    });

    // ---------------- Giữ dữ liệu có thời hạn (xóa thông tin cá nhân và nhật ký cũ) ----------------
    s.get('/integrations/retention', async (req) => { chainOnly(req); return { config: retentionConfig(db), defaults: RETENTION_DEFAULTS, last: getSetting(db, 'retention_last', null) }; });
    s.put('/integrations/retention', async (req) => {
      chainOnly(req);
      const r = validateRetention(req.body);
      if (r.error) throw bad('BAD_RETENTION', r.error);
      reauth(req); // rút ngắn thời hạn là xóa hẳn dữ liệu cũ
      const before = retentionConfig(db);
      setSetting(db, RETENTION_KEY, { ...before, ...r.value });
      audit(db, { actorType: 'admin', actorId: req.user.id, action: 'retention.config_saved', entity: 'settings', entityId: RETENTION_KEY, data: { before, after: retentionConfig(db) } });
      return { config: retentionConfig(db) };
    });
    s.post('/integrations/retention/run', async (req) => {
      chainOnly(req);
      reauth(req);
      const last = runRetention(ctx);
      audit(db, { actorType: 'admin', actorId: req.user.id, action: 'retention.run_manual', entity: 'settings', entityId: RETENTION_KEY, data: last.done });
      return { last };
    });

    // ---------------- Mã điểm của hệ thống giá (nhập từ file, ghép với chi nhánh) ----------------
    s.get('/pos-points', async (req) => {
      chainOnly(req);
      const rows = db.prepare(`SELECT p.ma_diem code, p.name, p.store_id storeId, s.name storeName, p.imported_at importedAt FROM price_points p LEFT JOIN stores s ON s.id = p.store_id ORDER BY p.ma_diem LIMIT 500`).all();
      const n = db.prepare('SELECT COUNT(*) n, COUNT(store_id) m FROM price_points').get();
      return { total: n.n, matched: n.m, rows };
    });
    const pointsFile = (req) => {
      const text = String(req.body?.text ?? '');
      if (text.length > 2_000_000) throw bad('FILE_TOO_BIG', 'File quá lớn');
      const parsed = readPoints(text);
      if (parsed.error) throw bad('BAD_FILE', parsed.error);
      return parsed;
    };
    s.post('/pos-points/preview', async (req) => {
      chainOnly(req);
      const parsed = pointsFile(req);
      return { columns: parsed.columns, ...matchPoints(db, parsed) };
    });
    s.post('/pos-points/apply', async (req) => {
      chainOnly(req);
      const parsed = pointsFile(req);
      if (matchPoints(db, parsed).rows.some((r) => r.status === 'ok')) reauth(req); // có đổi Mã điểm của chi nhánh
      const { changed, ...r } = applyPoints(db, parsed);
      for (const c of changed) audit(db, { storeId: c.id, actorType: 'admin', actorId: req.user.id, action: 'store.updated', entity: 'store', entityId: c.id, data: { posCode: c.posCode, before: { posCode: c.before }, source: 'file' } });
      audit(db, { actorType: 'admin', actorId: req.user.id, action: 'pos_points.imported', entity: 'settings', entityId: 'pos_points', data: { saved: r.saved, assigned: r.assigned, ...r.summary } });
      return r;
    });

    // ---------------- API giá bán của đối tác ----------------
    s.get('/integrations/price-api', async (req) => {
      chainOnly(req);
      return { config: priceConfig(db), lastError: ctx.priceError || null, points: db.prepare('SELECT COUNT(*) n FROM price_points').get().n };
    });
    s.put('/integrations/price-api', async (req) => {
      chainOnly(req);
      reauth(req);
      const r = savePriceConfig(db, req.body || {});
      if (r.error) throw bad('BAD_PRICE_API', r.error);
      audit(db, { actorType: 'admin', actorId: req.user.id, action: 'price_api.saved', entity: 'settings', entityId: 'price_api', data: { enabled: r.config.enabled, url: r.config.url, timeoutSec: r.config.timeoutSec, cacheMin: r.config.cacheMin } });
      return r;
    });
    s.post('/integrations/price-api/test', async (req) => {
      chainOnly(req);
      const barcode = String(req.body?.barcode || '').trim();
      const st = db.prepare('SELECT id, pos_code FROM stores WHERE id = ?').get(String(req.body?.storeId || '').toUpperCase());
      if (!barcode) throw bad('BARCODE_REQUIRED', 'Nhập mã vạch cần tra');
      if (!st) throw notFound('STORE_NOT_FOUND', 'Không tìm thấy chi nhánh');
      if (!st.pos_code) throw conflict('NO_POS_CODE', 'Chi nhánh này chưa có mã điểm');
      const r = await callPriceApi(db, st.pos_code, barcode);
      return { ...r, maDiem: st.pos_code };
    });

    // ---------------- Xóa dữ liệu cá nhân theo yêu cầu của một khách ----------------
    s.post('/privacy/erase-preview', async (req) => {
      chainOnly(req);
      const r = previewErase(ctx, req.body?.email);
      if (r.error) throw bad('BAD_EMAIL', r.error);
      return r;
    });
    s.post('/privacy/erase', async (req) => {
      chainOnly(req);
      reauth(req);
      const email = String(req.body?.email ?? '').trim().toLowerCase();
      if (String(req.body?.confirm ?? '').trim().toLowerCase() !== email) throw bad('CONFIRM_MISMATCH', 'Nhập lại đúng email để xác nhận xóa');
      const r = eraseCustomer(ctx, email, { actor: req.user.id, note: req.body?.note });
      if (r.error) throw bad('BAD_EMAIL', r.error);
      return r;
    });

    // ---------------- Email (gửi mã xác nhận và bill cho khách) ----------------
    s.get('/integrations/email', async (req) => { chainOnly(req); return { email: publicSettings(db), secureModes: SECURE_MODES, tlsModes: TLS_MODES, publicUrl: config.publicUrl || null }; });
    s.put('/integrations/email', async (req) => {
      chainOnly(req);
      reauth(req);
      let r;
      try { r = saveSettings(db, req.body || {}); } catch (e) { if (/^(BAD_|CA_REQUIRED)/.test(e.code || '')) throw bad(e.code, e.message); throw e; }
      audit(db, { actorType: 'admin', actorId: req.user.id, action: 'email.config_saved', entity: 'settings', entityId: 'email', data: { host: r.host, port: r.port, secure: r.secure, user: r.user, from: r.from, tlsMode: r.tlsMode, caFingerprint: r.ca?.fingerprint || null } });
      return { email: r };
    });
    s.post('/integrations/email/test', async (req) => {
      chainOnly(req);
      const to = String(req.body?.to || '').trim();
      if (!isEmail(to)) throw bad('BAD_EMAIL', 'Nhập email nhận thử');
      if (!ctx.mailer.enabled()) throw conflict('EMAIL_NOT_CONFIGURED', 'Hãy lưu máy chủ SMTP và địa chỉ người gửi trước');
      try {
        await ctx.mailer.send({ to, subject: 'Email thử từ BRG Scan & Checkout', text: 'Nếu bạn đọc được email này thì cấu hình gửi email đã đúng.', html: '<p>Nếu bạn đọc được email này thì cấu hình gửi email của <b>BRG Scan &amp; Checkout</b> đã đúng.</p>' });
      } catch (e) {
        audit(db, { actorType: 'admin', actorId: req.user.id, action: 'email.test_failed', entity: 'settings', entityId: 'email', data: { error: String(e.message).slice(0, 200) } });
        throw new HttpError(502, 'EMAIL_TEST_FAILED', `Gửi thử không được. ${explainMailError(e)}`);
      }
      audit(db, { actorType: 'admin', actorId: req.user.id, action: 'email.test_sent', entity: 'settings', entityId: 'email', data: { to } });
      return { ok: true };
    });

    // ---------------- Tích hợp ----------------
    s.get('/integrations', async (req) => {
      chainOnly(req);
      const einv = getSetting(db, 'einvoice', {});
      return {
        pos: {
          adapter: ctx.pos.name, connected: true,
          stores: db.prepare('SELECT s.id, s.name, s.pos_code, c.pos_stale_minutes stale, c.checkout_mode mode FROM stores s JOIN store_config c ON c.store_id = s.id ORDER BY s.name').all().map((st) => {
            const lag = lagMinutes(st.id); const basket = st.mode === 'basket';
            const unknown = db.prepare(`SELECT COUNT(*) n FROM unknown_barcodes WHERE store_id = ? AND status != 'resolved' AND last_seen >= ?`).get(st.id, new Date(Date.now() - 86400_000).toISOString()).n;
            return { id: st.id, name: st.name, basket, lastSync: ctx.pos.lastSync(st.id), lagMinutes: lag, stale: !basket && lag != null && lag > st.stale, staleLimit: st.stale, unknownBarcodes: unknown, posCode: st.pos_code };
          })
        },
        einvoice: { provider: ctx.invoicer.name, configured: ctx.invoicer.name !== 'mock', failNext: !!einv.failNext,
          pending: db.prepare(`SELECT COUNT(*) n FROM invoices WHERE status='pending'`).get().n, issued: db.prepare(`SELECT COUNT(*) n FROM invoices WHERE status='issued'`).get().n },
        priceApi: priceStatus(ctx),
        transfer: { qrProvider: 'self', providerAvailable: false },
        posApi: (() => {
          const since = new Date(Date.now() - 86400_000).toISOString();
          const n = (w) => db.prepare(`SELECT COUNT(*) n FROM transactions WHERE pos_order_ref IS NOT NULL AND pos_claimed_at >= ? ${w}`).get(since).n;
          return { keys: db.prepare('SELECT COUNT(*) n FROM integration_keys WHERE active = 1 AND (expires_at IS NULL OR expires_at > ?)').get(nowIso()).n, lastUsedAt: db.prepare('SELECT MAX(last_used_at) t FROM integration_keys').get().t,
            last24h: { claimed: n(''), paid: n(`AND pos_status = 'paid'`), cancelled: n(`AND pos_status = 'cancelled'`), differs: n(`AND ${DIFFERS_SQL}`), waiting: n(`AND pos_status = 'claimed'`) } };
        })(),
        isProd: config.isProd,
        hasClassicStores: !!db.prepare(`SELECT 1 FROM store_config WHERE checkout_mode = 'classic' LIMIT 1`).get(), // luồng cũ đang khóa: chỉ khi còn chi nhánh dùng mới hiện thẻ chuyển khoản QR và hóa đơn của BRG
        // Nguồn giá: bảng giá nhập bằng CSV (bản giả lập chạy trên chính bảng này) cho tới khi nối API giá thật.
        priceSource: ctx.pos.name === 'mock' ? 'csv' : ctx.pos.name,
        note: ctx.pos.name !== 'mock' ? null
          : config.isProd ? 'Giá và khuyến mãi đang lấy từ bảng giá nhập bằng file CSV (npm run import-products). Chưa nối API giá theo chi nhánh nên giá không tự cập nhật.'
          : 'Dsmart POS và hóa đơn điện tử đang chạy bản giả lập. Gắn hệ thống thật bằng cách viết adapter tương ứng (xem docs/07).'
      };
    });
    s.post('/integrations/pos/sync', async (req) => {
      chainOnly(req);
      const id = req.body?.storeId ? String(req.body.storeId).toUpperCase() : null;
      // Đang dùng API giá thì không đồng bộ danh mục (giá tra theo từng lần quét): báo rõ là đã bỏ qua
      if (priceConfig(db).enabled) return { results: [], skipped: 'price_api' };
      const r = id ? [ctx.pos.sync(id)] : ctx.pos.syncAll();
      audit(db, { actorType: 'admin', actorId: req.user.id, action: 'pos.sync', data: { storeId: id } });
      return { results: r };
    });
    s.post('/integrations/invoices/retry', async (req) => { chainOnly(req); return retryPendingInvoices(db, ctx.invoicer); });

    // ---------------- Khóa API cho Dsmart POS gọi vào ----------------
    s.get('/pos/keys', async (req) => {
      chainOnly(req);
      const now = nowIso();
      return { keys: db.prepare('SELECT id, name, prefix, store_id, active, created_by, created_at, last_used_at, expires_at, rotated_from FROM integration_keys ORDER BY id DESC').all()
        .map((k) => ({ id: k.id, name: k.name, prefix: k.prefix, storeId: k.store_id, active: !!k.active && !(k.expires_at && k.expires_at <= now), expiresAt: k.active && k.expires_at && k.expires_at > now ? k.expires_at : null, expired: !!k.active && !!k.expires_at && k.expires_at <= now, rotatedFrom: k.rotated_from, createdBy: k.created_by, createdAt: k.created_at, lastUsedAt: k.last_used_at })) };
    });
    s.post('/pos/keys', async (req) => {
      chainOnly(req);
      reauth(req);
      const name = String(req.body?.name || '').trim();
      if (!name) throw bad('NAME_REQUIRED', 'Đặt tên cho khóa (ví dụ tên phần mềm Dsmart POS)');
      const storeId = req.body?.storeId ? String(req.body.storeId).toUpperCase() : null;
      if (storeId) getStoreConfig(db, storeId);
      const k = newKey();
      const r = db.prepare('INSERT INTO integration_keys(name,key_hash,prefix,store_id,created_by,created_at) VALUES(?,?,?,?,?,?)').run(name.slice(0, 60), k.hash, k.prefix, storeId, req.user.id, nowIso());
      audit(db, { storeId, actorType: 'admin', actorId: req.user.id, action: 'pos.key_created', entity: 'integration_key', entityId: String(r.lastInsertRowid), data: { name } });
      return { id: r.lastInsertRowid, key: k.raw, prefix: k.prefix, note: 'Khóa chỉ hiện một lần, hãy chép và gửi cho nhà cung cấp Dsmart POS' };
    });
    // Luân chuyển khóa: tạo khóa mới cùng tên và phạm vi, khóa cũ còn dùng thêm một thời gian chuyển tiếp (hoặc thu hồi ngay) để hai bên đổi khóa không bị gián đoạn.
    s.post('/pos/keys/:id/rotate', async (req) => {
      chainOnly(req);
      reauth(req);
      const old = db.prepare('SELECT * FROM integration_keys WHERE id = ?').get(Number(req.params.id));
      if (!old || !old.active || (old.expires_at && old.expires_at <= nowIso())) throw notFound('KEY_NOT_FOUND', 'Không tìm thấy khóa đang dùng');
      if (old.expires_at) throw conflict('ALREADY_ROTATING', 'Khóa này đang trong thời gian chuyển tiếp (đã có khóa mới thay thế). Hãy dùng khóa mới hoặc thu hồi khóa cũ.');
      const gh = req.body?.graceHours;
      const grace = gh === undefined ? 24 : (typeof gh === 'number' || (typeof gh === 'string' && /^\d+$/.test(gh)) ? Number(gh) : NaN); // chỉ nhận số, không để null/rỗng/mảng thành 0 (thu hồi ngay)
      if (![0, 1, 24, 168].includes(grace)) throw bad('BAD_GRACE', 'Thời gian chuyển tiếp chỉ có 0 (thu hồi ngay), 1, 24 hoặc 168 giờ');
      const k = newKey();
      const ts = nowIso();
      let newId; let oldExpires = null;
      db.transaction(() => {
        newId = db.prepare('INSERT INTO integration_keys(name,key_hash,prefix,store_id,created_by,created_at,rotated_from) VALUES(?,?,?,?,?,?,?)').run(old.name, k.hash, k.prefix, old.store_id, req.user.id, ts, old.id).lastInsertRowid;
        if (grace === 0) db.prepare('UPDATE integration_keys SET active = 0 WHERE id = ?').run(old.id);
        else { oldExpires = new Date(Date.now() + grace * 3600_000).toISOString(); db.prepare('UPDATE integration_keys SET expires_at = ? WHERE id = ?').run(oldExpires, old.id); }
        audit(db, { storeId: old.store_id, actorType: 'admin', actorId: req.user.id, action: 'pos.key_rotated', entity: 'integration_key', entityId: String(old.id), data: { name: old.name, newKeyId: Number(newId), graceHours: grace } }); // cùng giao dịch: tạo khóa mới và ghi nhật ký cùng thành công hoặc cùng hủy
      })();
      return { id: newId, key: k.raw, prefix: k.prefix, name: old.name, oldKeyId: old.id, oldExpiresAt: oldExpires, note: 'Khóa mới chỉ hiện một lần, hãy chép và gửi cho nhà cung cấp Dsmart POS' };
    });
    s.delete('/pos/keys/:id', async (req) => {
      chainOnly(req);
      reauth(req);
      const r = db.prepare('UPDATE integration_keys SET active = 0 WHERE id = ?').run(Number(req.params.id));
      if (!r.changes) throw notFound('KEY_NOT_FOUND', 'Không tìm thấy khóa');
      audit(db, { actorType: 'admin', actorId: req.user.id, action: 'pos.key_revoked', entity: 'integration_key', entityId: String(req.params.id) });
      return { ok: true };
    });
    // ---------------- Thời gian và giới hạn giỏ hàng: chung toàn chuỗi + ghi đè riêng từng chi nhánh ----------------
    s.get('/cart-limits', async (req) => {
      const c = limitsConfig(db);
      if (req.user.role === 'branch_admin') { // quản trị chi nhánh chỉ xem phần của chi nhánh mình
        if (!req.user.store_id) throw forbidden('NO_STORE', 'Tài khoản chưa gắn chi nhánh');
        c.stores = c.stores[req.user.store_id] ? { [req.user.store_id]: c.stores[req.user.store_id] } : {};
      }
      return c;
    });
    s.put('/cart-limits', async (req) => {
      chainOnly(req);
      reauth(req);
      const r = saveGlobal(db, req.body?.values);
      if (r.error) throw bad('BAD_LIMITS', r.error);
      audit(db, { actorType: 'admin', actorId: req.user.id, action: 'limits.global_saved', entity: 'setting', entityId: 'cart_limits', data: { before: r.before, after: r.after } });
      return limitsConfig(db);
    });
    s.put('/cart-limits/stores/:id', async (req) => {
      chainOnly(req);
      reauth(req);
      const id = String(req.params.id).toUpperCase();
      getStoreConfig(db, id);
      const r = saveStore(db, id, req.body?.values === null ? null : req.body?.values || {});
      if (r.error) throw bad('BAD_LIMITS', r.error);
      audit(db, { storeId: id, actorType: 'admin', actorId: req.user.id, action: 'limits.store_saved', entity: 'store', entityId: id, data: { before: r.before, after: r.after } });
      return limitsConfig(db);
    });

    // Mẫu link giao dịch: BRG tự dựng từ posOrderRef khi Dsmart POS không gửi transactionUrl
    s.get('/pos/links', async (req) => { chainOnly(req); return posLinkConfig(db); });
    s.put('/pos/links', async (req) => {
      chainOnly(req);
      reauth(req);
      const r = savePosLinkConfig(db, req.body);
      if (r.error) throw bad('BAD_TEMPLATE', r.error);
      audit(db, { actorType: 'admin', actorId: req.user.id, action: 'pos.links_saved', entity: 'setting', entityId: 'pos_links', data: r.config });
      return r.config;
    });
    s.get('/pos/orders', async (req) => {
      const sc = scopeOf(req); const names = storeNames();
      const where = [sc.w(), 'pos_order_ref IS NOT NULL']; const args = [...sc.args];
      if (req.query.status) { where.push('pos_status = ?'); args.push(String(req.query.status)); }
      if (req.query.differs) where.push(DIFFERS_SQL);
      // Toàn chuỗi có nhiều đơn: đơn đang chờ Dsmart POS lên trước để không bị rơi khỏi 200 dòng.
      const list = (more, n) => db.prepare(`SELECT * FROM transactions WHERE ${[...where, ...more].join(' AND ')} ORDER BY created_at DESC LIMIT ${n}`).all(...args);
      const first = sc.all ? list(["pos_status = 'claimed'"], 200) : [];
      const rows = !sc.all ? list([], 200) : first.length < 200 ? [...first, ...list(["(pos_status IS NULL OR pos_status <> 'claimed')"], 200 - first.length)] : first;
      return { orders: rows.map((t) => ({ transactionId: t.id, storeId: t.store_id, storeName: names[t.store_id], code: t.cart_code, posOrderRef: t.pos_order_ref, posStatus: t.pos_status, status: t.status, brgTotal: t.total, posAmount: t.pos_amount,
        differs: amountDiffers(t), invoiceNo: t.pos_invoice_no, cashier: t.pos_cashier, terminal: t.pos_terminal, claimedAt: t.pos_claimed_at, paidAt: billAt(t), exitStatus: t.exit_status })) };
    });

    // Việc cần xử lý: báo thanh toán bị từ chối, thu hai lần, thu thấp bất thường, đã quét ở quầy mà chưa báo thanh toán.
    s.get('/pos/issues', async (req) => listIssues(ctx, scopeOf(req), storeNames()));
    s.post('/pos/issues/resolve', async (req) => resolveIssue(ctx, req.user, req.body || {}));

    // Giải cứu khách khi Dsmart POS đã nhận giỏ nhưng không báo kết quả (Dsmart POS sập giữa chừng): quản lý nhả giỏ về cho khách.
    // Giỏ QR: nếu sau đó Dsmart POS vẫn báo "đã thanh toán" thì BRG vẫn ghi nhận (ghi nhật ký "thanh toán sau khi hủy"). Luồng cũ (carts/orders) thì từ chối ORDER_CANCELLED và cần đối soát tay.
    s.post('/pos/orders/:id/release', async (req) => {
      const tx = txScoped(req);
      if (tx.status !== 'awaiting_counter' || tx.pos_status !== 'claimed') throw conflict('NOT_CLAIMED', 'Chỉ nhả được giỏ đã được Dsmart POS nhận mà chưa thanh toán');
      const reason = String(req.body?.reason || '').trim();
      if (!reason) throw bad('REASON_REQUIRED', 'Hãy nhập lý do nhả giỏ');
      db.transaction(() => {
        db.prepare(`UPDATE transactions SET status='cancelled', pos_status='cancelled' WHERE id = ?`).run(tx.id);
        db.prepare(`UPDATE scan_sessions SET status='active', last_activity = ? WHERE id = ?`).run(nowIso(), tx.session_id);
        audit(db, { storeId: tx.store_id, actorType: 'admin', actorId: req.user.id, action: 'pos.released', entity: 'transaction', entityId: tx.id, data: { reason, posOrderRef: tx.pos_order_ref } });
      })();
      return { ok: true };
    });

    // Công cụ thử nghiệm: giả lập Dsmart POS đổi giá/tồn kho (không có khi chạy production).
    s.post('/dev/pos-product', async (req) => {
      chainOnly(req);
      if (config.isProd) throw forbidden('DEV_ONLY', 'Chỉ dùng ở môi trường thử');
      const b = req.body || {};
      const id = String(b.storeId || '').toUpperCase();
      const row = db.prepare('SELECT * FROM pos_products WHERE store_id = ? AND sku = ?').get(id, String(b.sku || ''));
      if (!row) throw notFound('PRODUCT_NOT_FOUND', 'Không tìm thấy sản phẩm trong Dsmart POS giả lập');
      db.prepare('UPDATE pos_products SET price=?, stock=?, active=?, updated_at=? WHERE store_id=? AND sku=?')
        .run(b.price ?? row.price, b.stock ?? row.stock, b.active === undefined ? row.active : (b.active ? 1 : 0), nowIso(), id, row.sku);
      if (b.sync) ctx.pos.sync(id);
      return { ok: true };
    });
    // Công cụ thử nghiệm: đóng vai Dsmart POS gọi API (nhận giỏ, báo thanh toán, báo hủy) mà không cần khóa API.
    s.post('/dev/pos-simulate', async (req) => {
      chainOnly(req);
      if (config.isProd) throw forbidden('DEV_ONLY', 'Chỉ dùng ở môi trường thử');
      const b = req.body || {};
      const scope = { keyId: 0, name: 'Giả lập Dsmart POS', storeId: null };
      const ref = String(b.ref || '');
      switch (b.action) {
        case 'preview': return { result: previewCart(ctx, scope, b.code) };
        case 'claim': return claimCart(ctx, scope, b.code, { posOrderRef: ref, cashier: b.cashier, terminal: b.terminal });
        case 'paid': return orderPaid(ctx, scope, ref, { amount: Number(b.amount), method: b.method, invoiceNo: b.invoiceNo, cashier: b.cashier });
        case 'cancelled': return orderCancelled(ctx, scope, ref, { reason: b.reason });
        case 'status': return orderStatus(ctx, scope, ref);
        default: throw bad('BAD_ACTION', 'action phải là preview, claim, paid, cancelled hoặc status');
      }
    });
    s.get('/dev/pos-products', async (req) => {
      chainOnly(req);
      if (config.isProd) throw forbidden('DEV_ONLY', 'Chỉ dùng ở môi trường thử');
      return { products: db.prepare('SELECT sku, barcode, name, price, stock, active FROM pos_products WHERE store_id = ? ORDER BY name').all(storeOf(req)) };
    });

    // ---------------- A04 Báo cáo ----------------
    const buildReport = (req) => {
      const from = String(req.query.from || localDate(new Date(Date.now() - 6 * 86400_000).toISOString()));
      const to = String(req.query.to || localDate());
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw bad('BAD_RANGE', 'Khoảng ngày không hợp lệ');
      if ((new Date(to) - new Date(from)) / 86400_000 > 92) throw bad('RANGE_TOO_LONG', 'Chọn tối đa 93 ngày');
      let storeId = null;
      if (req.user.role === 'branch_admin') storeId = req.user.store_id;
      else if (req.query.storeId && req.query.storeId !== 'all') storeId = String(req.query.storeId).toUpperCase();
      const rows = [];
      for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d = new Date(d.getTime() + 86400_000)) {
        const date = d.toISOString().slice(0, 10);
        rows.push({ date, ...dayStats(storeId, date) });
      }
      const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
      const totals = { tx: sum('tx'), revenue: sum('revenue'), cash: sum('cash'), transfer: sum('transfer'), other: sum('other'), checks: sum('checks'), mismatches: sum('mismatches'), extraTx: sum('extraTx'), extraQty: sum('extraQty'), extraValue: sum('extraValue'), lessTx: sum('lessTx'), lineTx: sum('lineTx') };
      totals.extraRate = totals.lineTx ? totals.extraTx / totals.lineTx : null; // chỉ tính trên đơn có danh sách hàng
      totals.mismatchRate = totals.tx ? totals.mismatches / totals.tx : 0;
      return { from, to, storeId, rows, totals };
    };
    s.get('/reports', async (req) => buildReport(req));
    s.get('/reports.csv', async (req, reply) => {
      const r = buildReport(req);
      const lines = ['Ngày,Giao dịch,Doanh thu,Tiền mặt,Chuyển khoản,Khác,Lượt kiểm tra,Chênh lệch,Giao dịch có hàng thêm ở quầy,Số mặt hàng thêm,Giá trị hàng thêm,Giao dịch khách bớt hàng,Giao dịch có danh sách hàng từ Dsmart POS'];
      for (const x of r.rows) lines.push([x.date, x.tx, x.revenue, x.cash, x.transfer, x.other, x.checks, x.mismatches, x.extraTx, x.extraQty, x.extraValue, x.lessTx, x.lineTx].join(','));
      lines.push(['Tổng', r.totals.tx, r.totals.revenue, r.totals.cash, r.totals.transfer, r.totals.other, r.totals.checks, r.totals.mismatches, r.totals.extraTx, r.totals.extraQty, r.totals.extraValue, r.totals.lessTx, r.totals.lineTx].join(','));
      reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="bao-cao-${r.from}-${r.to}.csv"`);
      return '﻿' + lines.join('\r\n');
    });

    // ---------------- Đánh giá khách hàng ----------------
    s.get('/feedback', async (req) => feedbackReport(db, req.user, req.query));
    s.get('/feedback.csv', async (req, reply) => {
      const r = feedbackCsv(db, req.user, req.query);
      reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${r.filename}"`);
      return r.csv;
    });

    // ---------------- A05 Tài khoản & phân quyền ----------------
    const strongPassword = (p) => typeof p === 'string' && p.length >= 8 && /[A-Za-z]/.test(p) && /\d/.test(p);
    const validPin = (p) => /^\d{4,6}$/.test(String(p || ''));
    const userScoped = (req) => {
      const u = db.prepare('SELECT * FROM staff WHERE id = ?').get(String(req.params.id).toUpperCase());
      if (!u) throw notFound('USER_NOT_FOUND', 'Không tìm thấy tài khoản');
      if (req.user.role === 'branch_admin' && u.id !== req.user.id && (u.store_id !== req.user.store_id || !STAFF_ROLES.includes(u.role))) throw forbidden(); // quản trị chi nhánh được quản lý chính mình (passkey, 2 bước)
      return u;
    };
    s.get('/users', async (req) => {
      const rows = req.user.role === 'branch_admin'
        ? db.prepare('SELECT * FROM staff WHERE store_id = ? ORDER BY id').all(req.user.store_id)
        : db.prepare('SELECT * FROM staff ORDER BY id').all();
      return { users: rows.map(userView), permissions: PERMISSIONS };
    });
    s.post('/users', async (req) => {
      const b = req.body || {};
      const role = b.role;
      if (!ROLES.includes(role)) throw bad('BAD_ROLE', 'Vai trò không hợp lệ');
      if (role === 'chain_admin' || role === 'branch_admin') reauth(req); // tạo tài khoản quản trị
      let storeId = b.storeId ? String(b.storeId).toUpperCase() : null;
      if (req.user.role === 'branch_admin') {
        if (!STAFF_ROLES.includes(role)) throw forbidden('CHAIN_ONLY', 'Chỉ quản trị chuỗi tạo được quản trị viên');
        storeId = req.user.store_id;
      }
      if (role !== 'chain_admin') { if (!storeId) throw bad('STORE_REQUIRED', 'Chọn chi nhánh cho tài khoản này'); getStoreConfig(db, storeId); } else storeId = null;
      if (!String(b.name || '').trim()) throw bad('NAME_REQUIRED', 'Nhập họ tên');
      const isAdminRole = role === 'chain_admin' || role === 'branch_admin';
      // PIN dùng để vào app nhân viên: bắt buộc với nhân viên, tùy chọn với quản trị.
      if ((!isAdminRole || b.pin) && !validPin(b.pin)) throw bad('BAD_PIN', 'PIN gồm 4–6 chữ số');
      if (isAdminRole && !strongPassword(b.password)) throw bad('WEAK_PASSWORD', 'Mật khẩu tối thiểu 8 ký tự, có cả chữ và số');
      const username = cleanUsername(b.username);
      if (username === false) throw bad('BAD_USERNAME', 'Tên đăng nhập gồm 3–40 ký tự: chữ không dấu, số, dấu chấm, gạch dưới hoặc gạch ngang (ví dụ anh.dp)');
      if (username && usernameTaken(db, username)) throw conflict('USERNAME_TAKEN', 'Tên đăng nhập này đã có người dùng');
      const email = b.email ? String(b.email).trim().toLowerCase() : null;
      if (email && !isEmail(email)) throw bad('BAD_EMAIL', 'Email không hợp lệ');
      if (email && usernameTaken(db, email, '')) throw conflict('EMAIL_TAKEN', 'Email này đã dùng cho tài khoản khác');
      let id = String(b.id || '').trim().toUpperCase();
      if (!id) {
        const prefix = isAdminRole ? 'QT' : 'NV';
        const max = db.prepare(`SELECT id FROM staff WHERE id LIKE ? ORDER BY id DESC LIMIT 1`).get(`${prefix}%`);
        id = prefix + String((max ? parseInt(max.id.slice(2), 10) || 0 : 0) + 1).padStart(4, '0');
      }
      if (!/^[A-Z0-9]{3,10}$/.test(id)) throw bad('BAD_ID', 'Mã tài khoản gồm 3–10 chữ hoa hoặc số');
      if (db.prepare('SELECT 1 FROM staff WHERE id = ?').get(id)) throw conflict('DUPLICATE', 'Mã tài khoản đã tồn tại');
      db.prepare(`INSERT INTO staff(id,store_id,name,role,email,username,pin_hash,pw_hash,created_at) VALUES(?,?,?,?,?,?,?,?,?)`)
        .run(id, storeId, b.name.trim(), role, email, username, b.pin ? hashSecret(b.pin) : null, isAdminRole ? hashSecret(b.password) : null, nowIso());
      audit(db, { storeId, actorType: 'admin', actorId: req.user.id, action: 'user.created', entity: 'user', entityId: id, data: { role } });
      return { user: userView(db.prepare('SELECT * FROM staff WHERE id = ?').get(id)) };
    });
    s.put('/users/:id', async (req) => {
      const u = userScoped(req);
      const b = req.body || {};
      if (u.id === req.user.id && b.active === false) throw conflict('SELF_LOCK', 'Không thể tự khóa tài khoản của mình');
      let role = u.role;
      if (b.role !== undefined) {
        if (!ROLES.includes(b.role)) throw bad('BAD_ROLE', 'Vai trò không hợp lệ');
        if (req.user.role === 'branch_admin' && !STAFF_ROLES.includes(b.role)) throw forbidden();
        role = b.role;
        if ((role === 'chain_admin' && u.role !== 'chain_admin') || (role === 'branch_admin' && !['chain_admin', 'branch_admin'].includes(u.role))) reauth(req); // nâng lên quyền quản trị
      }
      // Luôn còn ít nhất một quản trị chuỗi đang hoạt động (không tự khóa mình ra khỏi hệ thống)
      if (u.role === 'chain_admin' && u.active && (role !== 'chain_admin' || b.active === false) && !db.prepare("SELECT 1 FROM staff WHERE role = 'chain_admin' AND active = 1 AND id <> ?").get(u.id)) throw conflict('LAST_CHAIN_ADMIN', 'Đây là quản trị chuỗi cuối cùng, không thể hạ quyền hoặc khóa');
      if (role === 'branch_admin' && !u.store_id) throw bad('STORE_REQUIRED', 'Quản trị chi nhánh phải gắn với một chi nhánh');
      let username = u.username || null;
      if (b.username !== undefined) {
        if (req.user.role !== 'chain_admin') throw forbidden('CHAIN_ONLY', 'Chỉ quản trị chuỗi đổi tên đăng nhập');
        username = cleanUsername(b.username);
        if (username === false) throw bad('BAD_USERNAME', 'Tên đăng nhập gồm 3–40 ký tự: chữ không dấu, số, dấu chấm, gạch dưới hoặc gạch ngang (ví dụ anh.dp)');
        if (username && usernameTaken(db, username, u.id)) throw conflict('USERNAME_TAKEN', 'Tên đăng nhập này đã có người dùng');
      }
      const emailNext = b.email === undefined ? u.email : (String(b.email).trim().toLowerCase() || null);
      if (b.email !== undefined && emailNext && !isEmail(emailNext)) throw bad('BAD_EMAIL', 'Email không hợp lệ');
      if (b.email !== undefined && emailNext && usernameTaken(db, emailNext, u.id)) throw conflict('EMAIL_TAKEN', 'Email này đã dùng cho tài khoản khác');
      db.prepare('UPDATE staff SET username=?, name=?, email=?, role=?, active=?, failed=0, locked_until=CASE WHEN ? = 1 THEN NULL ELSE locked_until END WHERE id=?')
        .run(username, b.name?.trim() || u.name, emailNext, role, b.active === undefined ? u.active : (b.active ? 1 : 0), b.active ? 1 : 0, u.id);
      if (role !== u.role || (b.active !== undefined && !b.active)) revokeSessions(db, u.id, { passkeys: b.active !== undefined && !b.active }); // đổi vai trò hoặc khóa tài khoản: thu hồi phiên đang dùng
      audit(db, { storeId: u.store_id, actorType: 'admin', actorId: req.user.id, action: 'user.updated', entity: 'user', entityId: u.id, data: { role: b.role, active: b.active } });
      return { user: userView(db.prepare('SELECT * FROM staff WHERE id = ?').get(u.id)) };
    });
    s.post('/users/:id/reset-pin', async (req) => {
      reauth(req);
      const u = userScoped(req);
      if (!validPin(req.body?.pin)) throw bad('BAD_PIN', 'PIN gồm 4–6 chữ số');
      db.prepare('UPDATE staff SET pin_hash = ?, failed = 0, locked_until = NULL WHERE id = ?').run(hashSecret(req.body.pin), u.id);
      revokeSessions(db, u.id);
      audit(db, { storeId: u.store_id, actorType: 'admin', actorId: req.user.id, action: 'user.pin_reset', entity: 'user', entityId: u.id });
      return { ok: true };
    });
    s.post('/users/:id/reset-password', async (req) => {
      chainOnly(req);
      reauth(req);
      const u = userScoped(req);
      if (!strongPassword(req.body?.password)) throw bad('WEAK_PASSWORD', 'Mật khẩu tối thiểu 8 ký tự, có cả chữ và số');
      db.prepare('UPDATE staff SET pw_hash = ?, failed = 0, locked_until = NULL WHERE id = ?').run(hashSecret(req.body.password), u.id);
      db.prepare('DELETE FROM passkeys WHERE staff_id = ?').run(u.id); // mật khẩu bị đặt lại vì nghi lộ: gỡ cả passkey
      revokeSessions(db, u.id);
      audit(db, { storeId: u.store_id, actorType: 'admin', actorId: req.user.id, action: 'user.password_reset', entity: 'user', entityId: u.id });
      return { ok: true };
    });
    // ---------------- Xác thực 2 bước: bật/đổi thiết bị (2 bước: nhận mã bí mật, rồi nhập mã 6 số để xác nhận), gỡ ----------------
    // Chính chủ hoặc quản trị chuỗi. Chính chủ đang có xác thực 2 bước thì phải nhập mã hiện tại để đổi hoặc gỡ.
    const totpActor = (req) => {
      const u = userScoped(req);
      if (u.id !== req.user.id && req.user.role !== 'chain_admin') throw forbidden();
      if (!isManager(u)) throw bad('NOT_ADMIN', 'Chỉ tài khoản quản trị mới dùng xác thực 2 bước');
      return u;
    };
    const needCurrent = (req, u) => {
      if (u.id === req.user.id && u.totp_secret && !checkTotp(db, u, String(req.body?.currentCode || req.body?.code || ''))) throw unauthorized('BAD_TOTP', 'Nhập đúng mã 6 số hiện tại trong app xác thực để tiếp tục');
    };
    s.post('/users/:id/totp/begin', async (req) => {
      const u = totpActor(req);
      if (u.id !== req.user.id) reauth(req); // đổi 2 bước của người khác
      needCurrent(req, u);
      const secret = randomSecret();
      return { secret, uri: otpauthUri(secret, u.email || u.username || u.id), confirmToken: sign({ uid: u.id, kind: 'totp-enroll', secret, by: req.user.id }, 10 / 60) };
    });
    s.post('/users/:id/totp/confirm', async (req) => {
      const u = totpActor(req);
      const p = verify(String(req.body?.confirmToken || ''));
      if (!p || p.kind !== 'totp-enroll' || p.uid !== u.id || p.by !== req.user.id) throw unauthorized('EXPIRED', 'Phiên thiết lập đã hết hạn, hãy bắt đầu lại');
      if (!verifyTotp(p.secret, String(req.body?.code || ''))) throw unauthorized('BAD_TOTP', 'Mã xác thực chưa đúng');
      const changed = !!u.totp_secret;
      db.prepare('UPDATE staff SET totp_secret = ?, totp_last = ? WHERE id = ?').run(sealTotp(p.secret), matchTotpStep(p.secret, req.body?.code) ?? null, u.id);
      audit(db, { storeId: u.store_id, actorType: 'admin', actorId: req.user.id, action: 'user.totp_on', entity: 'user', entityId: u.id, data: { changed } });
      return { enabled: true };
    });
    s.post('/users/:id/totp', async (req) => {
      const u = totpActor(req);
      if (req.body?.enable !== false) throw bad('USE_BEGIN', 'Bật hoặc đổi xác thực 2 bước bằng /totp/begin rồi /totp/confirm');
      if (securityPolicy(db).require2fa) throw conflict('TOTP_REQUIRED', 'Hệ thống đang bắt buộc xác thực 2 bước. Quản trị chuỗi cần tắt "Bắt buộc xác thực 2 bước" ở mục Chính sách bảo mật trước khi gỡ');
      needCurrent(req, u);
      db.prepare('UPDATE staff SET totp_secret = NULL WHERE id = ?').run(u.id);
      audit(db, { storeId: u.store_id, actorType: 'admin', actorId: req.user.id, action: 'user.totp_off', entity: 'user', entityId: u.id });
      return { enabled: false };
    });

    // ---------------- Vân tay / khuôn mặt (passkey) ----------------
    const passkeyView = (r) => ({ id: r.id, name: r.name || 'Thiết bị', createdAt: r.created_at, lastUsedAt: r.last_used_at });
    s.get('/users/:id/passkeys', async (req) => {
      const u = userScoped(req);
      if (u.id !== req.user.id && req.user.role !== 'chain_admin') throw forbidden();
      return { passkeys: db.prepare('SELECT * FROM passkeys WHERE staff_id = ? ORDER BY created_at').all(u.id).map(passkeyView) };
    });
    s.post('/passkeys/options', async (req) => {
      reauth(req);
      try { return registrationOptions(req, req.user, db.prepare('SELECT credential_id FROM passkeys WHERE staff_id = ?').all(req.user.id).map((r) => r.credential_id)); }
      catch (e) { throw bad('NO_ORIGIN', e.message); }
    });
    s.post('/passkeys/register', async (req) => {
      reauth(req); // thêm thiết bị đăng nhập không mật khẩu là thao tác nhạy cảm
      let r;
      try { r = verifyRegistration(req, req.body, req.user.id); } catch (e) { throw bad('BAD_PASSKEY', e.message || 'Không đăng ký được thiết bị'); }
      if (db.prepare('SELECT 1 FROM passkeys WHERE id = ?').get(r.hash)) throw conflict('PASSKEY_EXISTS', 'Thiết bị này đã đăng ký rồi');
      if (db.prepare('SELECT COUNT(*) n FROM passkeys WHERE staff_id = ?').get(req.user.id).n >= 10) throw conflict('TOO_MANY', 'Tối đa 10 thiết bị cho mỗi tài khoản');
      const name = String(req.body?.name || '').trim().slice(0, 60) || 'Thiết bị của tôi';
      db.prepare('INSERT INTO passkeys(id,staff_id,credential_id,name,public_key,alg,counter,created_at) VALUES(?,?,?,?,?,?,?,?)').run(r.hash, req.user.id, r.credentialId, name, JSON.stringify(r.jwk), r.alg, r.counter, nowIso());
      audit(db, { storeId: req.user.store_id, actorType: 'admin', actorId: req.user.id, action: 'user.passkey_added', entity: 'user', entityId: req.user.id, data: { name } });
      return { passkeys: db.prepare('SELECT * FROM passkeys WHERE staff_id = ? ORDER BY created_at').all(req.user.id).map(passkeyView) };
    });
    s.delete('/users/:id/passkeys/:pid', async (req) => {
      reauth(req);
      const u = userScoped(req);
      if (u.id !== req.user.id && req.user.role !== 'chain_admin') throw forbidden();
      const n = db.prepare('DELETE FROM passkeys WHERE id = ? AND staff_id = ?').run(String(req.params.pid), u.id).changes;
      if (!n) throw notFound('PASSKEY_NOT_FOUND', 'Không tìm thấy thiết bị');
      audit(db, { storeId: u.store_id, actorType: 'admin', actorId: req.user.id, action: 'user.passkey_removed', entity: 'user', entityId: u.id });
      return { ok: true };
    });

    // ---------------- Chính sách bảo mật đăng nhập ----------------
    s.get('/security', async (req) => { chainOnly(req); return { policy: securityPolicy(db) }; });
    s.put('/security', async (req) => {
      chainOnly(req);
      reauth(req);
      const cur = getSetting(db, 'security', {});
      const next = { ...cur };
      for (const k of ['require2fa', 'requireCaptcha', 'singleSession', 'requireReauth']) if (typeof req.body?.[k] === 'boolean') next[k] = req.body[k];
      setSetting(db, 'security', next);
      audit(db, { actorType: 'admin', actorId: req.user.id, action: 'security.policy_changed', entity: 'settings', entityId: 'security', data: securityPolicy(db) });
      return { policy: securityPolicy(db) };
    });

    // ---------------- A06 Trong ngày ----------------
    s.get('/today', async (req) => {
      const sc = scopeOf(req); const storeId = sc.id;
      const date = localDate();
      const d = dayStats(storeId, date);
      const live = new Date(Date.now() - 2 * 3600_000).toISOString();
      let byStore;
      if (sc.all) {
        const pay = byStoreId(`SELECT store_id, COUNT(DISTINCT CASE WHEN kind='main' THEN transaction_id END) tx, COALESCE(SUM(amount),0) revenue FROM payments WHERE voided_at IS NULL AND collected_at >= ? AND collected_at < ? GROUP BY store_id`, ...dayRange(date));
        const shop = byStoreId(`SELECT store_id, COUNT(*) n FROM scan_sessions WHERE status IN ('active','locked') AND last_activity >= ? GROUP BY store_id`, live);
        const wait = byStoreId(`SELECT store_id, COUNT(*) n FROM transactions WHERE status='awaiting_counter' GROUP BY store_id`);
        byStore = allStores().filter((x) => x.enabled || pay[x.id] || wait[x.id]).map((x) => ({ storeId: x.id, name: x.name, transactions: pay[x.id]?.tx || 0, revenue: pay[x.id]?.revenue || 0, inStore: shop[x.id]?.n || 0, waiting: wait[x.id]?.n || 0 }));
      }
      // COALESCE: để CSDL đi theo chỉ mục thời gian từ mới nhất và dừng ở dòng thứ 12, không gom mọi đơn đã thanh toán rồi mới sắp xếp.
      const last12 = db.prepare(`SELECT * FROM transactions WHERE ${sc.w()} AND COALESCE(status, '') IN ('paid','awaiting_counter') ORDER BY created_at DESC LIMIT 12`).all(...sc.args);
      const inStore = db.prepare(`SELECT COUNT(*) n FROM scan_sessions WHERE ${sc.w()} AND status IN ('active','locked') AND last_activity >= ?`)
        .get(...sc.args, live).n;
      const recent = txViews(ctx, last12);
      return { date, storeId, tiles: { transactions: d.tx, revenue: d.revenue, cash: d.cash, transfer: d.transfer, other: d.other, checks: d.checks, mismatches: d.mismatches, extraTx: d.extraTx, extraQty: d.extraQty, extraValue: d.extraValue, lessTx: d.lessTx, lineTx: d.lineTx }, inStore, recent, byStore,
        waiting: db.prepare(`SELECT COUNT(*) n FROM transactions WHERE ${sc.w()} AND status='awaiting_counter'`).get(...sc.args).n,
        held: db.prepare(`SELECT COUNT(*) n FROM transactions WHERE ${sc.w()} AND exit_status='held'`).get(...sc.args).n };
    });

    // ---------------- Giao dịch & truy vết (A07) ----------------
    s.get('/transactions', async (req) => {
      const sc = scopeOf(req);
      const where = [sc.w()]; const args = [...sc.args];
      if (req.query.date) { where.push('created_at >= ? AND created_at < ?'); args.push(...dayRange(String(req.query.date))); }
      if (req.query.status) { where.push('status = ?'); args.push(String(req.query.status)); }
      if (req.query.exit) { where.push('exit_status = ?'); args.push(String(req.query.exit)); }
      const q = normCode(req.query.q);
      if (q) { where.push(`REPLACE(REPLACE(UPPER(id || cart_code || transfer_content), '-', ''), ' ', '') LIKE ?`); args.push(`%${q}%`); }
      const rows = db.prepare(`SELECT * FROM transactions WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 200`).all(...args);
      return { transactions: txViews(ctx, rows) };
    });
    s.get('/transactions/:id', async (req) => {
      const tx = txScoped(req);
      const payments = db.prepare('SELECT * FROM payments WHERE transaction_id = ? ORDER BY id').all(tx.id);
      const checks = db.prepare('SELECT * FROM exit_checks WHERE transaction_id = ? ORDER BY id').all(tx.id);
      const invoices = db.prepare('SELECT id,type,email,tax_code,company_name,status,number,error,created_at FROM invoices WHERE transaction_id = ? ORDER BY id').all(tx.id);
      const scans = db.prepare(`SELECT type, COUNT(*) n, MIN(ts) first, MAX(ts) last FROM scan_events WHERE session_id = ? GROUP BY type`).all(tx.session_id);
      const started = db.prepare(`SELECT ts FROM scan_events WHERE session_id = ? AND type='session_started'`).get(tx.session_id);
      const events = [];
      if (started) events.push({ ts: started.ts, tone: 'info', text: 'Khách bắt đầu phiên mua sắm' });
      const sc = scans.find((x) => x.type === 'scan'), rm = scans.find((x) => x.type === 'remove'), qy = scans.find((x) => x.type === 'qty'), fl = scans.find((x) => x.type === 'scan_fail');
      if (sc) events.push({ ts: sc.last, tone: 'info', text: `Quét ${sc.n} lần, giữ ${tx.item_count} mặt hàng${rm ? `, xóa ${rm.n} lần` : ''}${qy ? `, sửa số lượng ${qy.n} lần` : ''}${fl ? `, ${fl.n} lần quét lỗi` : ''}` });
      for (const a of db.prepare(`SELECT * FROM audit_events WHERE entity='transaction' AND entity_id = ? ORDER BY id`).all(tx.id)) {
        const d = a.data ? JSON.parse(a.data) : {};
        const who = a.actor_id?.startsWith('Dsmart POS:') ? `Dsmart POS (${a.actor_id.slice(4)})` : a.actor_type === 'staff' ? `NV ${a.actor_id}` : a.actor_type === 'admin' ? `Quản trị ${a.actor_id}` : a.actor_type === 'customer' ? 'Khách' : 'Hệ thống';
        const map = {
          'cart.locked': ['info', `Khóa giỏ, chọn ${d.method === 'cash' ? 'tiền mặt' : 'chuyển khoản'}, ${d.total?.toLocaleString('vi-VN')}₫`],
          'cart.unlocked': ['info', 'Khách quay lại sửa giỏ hàng'],
          'cart.cancelled': ['warn', `Nhân viên hủy giỏ chờ thu${d.reason ? `: ${d.reason}` : ''}`],
          'payment.collected': ['ok', d.source === 'pos'
            ? `${who} báo đã thanh toán ${d.amount?.toLocaleString('vi-VN')}₫ (${({ cash: 'tiền mặt', qr_transfer: 'chuyển khoản', card: 'thẻ', ewallet: 'ví điện tử' })[d.method] || 'cách khác'})${d.invoiceNo ? `, hóa đơn ${d.invoiceNo}` : ''}${d.billAt ? `. Báo muộn: bill và doanh thu tính vào ngày thu ngân quét mã (${localDate(d.billAt).split('-').reverse().join('/')})` : ''}`
            : `${who} thu ${d.method === 'cash' ? `tiền mặt${d.cashReceived ? `, khách đưa ${d.cashReceived.toLocaleString('vi-VN')}₫, thối ${d.change?.toLocaleString('vi-VN')}₫` : ''}` : 'chuyển khoản (đã đối chiếu)'}`],
          'payment.refunded': ['warn', `${who} hoàn trả ${d.amount?.toLocaleString('vi-VN')}₫${d.reason ? `: ${d.reason}` : ''}`],
          'pos.paid_after_cancel': ['warn', `Dsmart POS báo đã thu ${d.amount?.toLocaleString('vi-VN')}₫ theo mã cũ (mã đã hết hạn hoặc khách đã sửa giỏ)${d.left ? `. ${d.left} mặt hàng quét thêm được chuyển sang giỏ mới` : ''}`],
          'cart.expired': ['warn', `Mã QR hết hạn vì quá ${d.lockedMinutes || ''} phút chưa thanh toán`],
          'pos.fetched': ['info', `Thu ngân quét giỏ ở quầy (${who})`],
          'pos.issue_resolved': ['ok', `${who} đánh dấu đã xử lý: ${d.note}`],
          'pos.claimed': ['info', `${who} nhận giỏ vào đơn Dsmart POS ${d.posOrderRef}${d.cashier ? `, thu ngân ${d.cashier}` : ''}`],
          'pos.amount_differs': ['warn', `Số tiền Dsmart POS ${d.posAmount?.toLocaleString('vi-VN')}₫ khác tạm tính ${d.brgTotal?.toLocaleString('vi-VN')}₫`],
          'pos.released': ['warn', `${who} nhả giỏ vì Dsmart POS không báo kết quả: ${d.reason}`],
          'pos.cancel_after_exit': ['warn', `Dsmart POS hủy đơn sau khi khách đã ra: ${d.reason}`],
          'payment.extra_collected': ['ok', `${who} thu bổ sung ${d.amount?.toLocaleString('vi-VN')}₫`],
          'invoice.issued': ['ok', `Hóa đơn điện tử ${d.number} (${d.type === 'company' ? 'công ty' : 'bán lẻ'})`],
          'invoice.failed': ['warn', `Xuất hóa đơn lỗi: ${d.error}`],
          'gate.check_required': ['warn', `${who} quét QR ở cổng, được chọn kiểm tra ngẫu nhiên`],
          'check.match': ['ok', `${who} kiểm tra ngẫu nhiên: khớp`],
          'check.mismatch': ['warn', `${who} kiểm tra ngẫu nhiên: chênh lệch${d.amount ? ` ${d.amount.toLocaleString('vi-VN')}₫` : ''}${d.note ? ` (${d.note})` : ''}`],
          'check.resolved_allow': ['ok', `${who} duyệt cho qua${d.note ? `: ${d.note}` : ''}`],
          'check.resolved_deny': ['warn', `${who} từ chối cho qua${d.note ? `: ${d.note}` : ''}`],
          'gate.exited': ['ok', a.actor_id === 'SYSTEM' ? `Hệ thống ghi nhận khách ra (${d.gate || 'không có bảo vệ'})` : `${who} quét QR ở ${d.gate || 'cổng ra'}, cho qua`],
          'transaction.voided': ['warn', `${who} hủy giao dịch: ${d.reason}`]
        };
        const m = map[a.action]; events.push({ ts: a.ts, tone: m?.[0] || 'info', text: m?.[1] || a.action });
      }
      events.sort((a, b) => a.ts.localeCompare(b.ts));
      return {
        transaction: txView(ctx, tx, { staff: true }), differs: amountDiffers(tx), events, voidReason: tx.void_reason, cartDiff: cartDiffOf(tx), feedback: feedbackOf(tx),
        refunds: db.prepare('SELECT ref, amount, method, reason, lines_json, created_at FROM refunds WHERE transaction_id = ? ORDER BY id').all(tx.id).map((r) => ({ ref: r.ref, amount: r.amount, method: r.method, reason: r.reason, at: r.created_at, lines: r.lines_json ? JSON.parse(r.lines_json) : [] })),
        payments: payments.map((p) => ({ id: p.id, kind: p.kind, method: p.method, amount: p.amount, cashReceived: p.cash_received, change: p.change_given, by: p.collected_by, at: p.collected_at, voided: !!p.voided_at })),
        checks: checks.map((c) => ({ id: c.id, place: c.place, result: c.result, kind: c.kind, amount: c.amount, note: c.note, action: c.action, by: c.staff_id, at: c.created_at, resolution: c.resolution, resolvedBy: c.resolved_by })),
        invoices
      };
    });
    s.post('/transactions/:id/void', async (req) => { const tx = txScoped(req); voidTransaction(ctx, req.user, tx.id, req.body?.reason); return { ok: true }; });
    s.post('/transactions/:id/resolve', async (req) => { const tx = txScoped(req); return resolveHeld(ctx, req.user, tx.id, req.body || {}); });

    // ---------------- A08 Nhân viên & ca ----------------
    const weekOf = (start) => {
      let monday;
      if (/^\d{4}-\d{2}-\d{2}$/.test(start)) monday = new Date(`${start}T00:00:00Z`);
      else { const t = new Date(`${localDate()}T00:00:00Z`); monday = new Date(t.getTime() - ((t.getUTCDay() + 6) % 7) * 86400_000); }
      return [...Array(7)].map((_, i) => new Date(monday.getTime() + i * 86400_000).toISOString().slice(0, 10));
    };
    /** Các ca (từ hôm nay trở đi) còn thiếu người của một chi nhánh. */
    const planWarnings = (cfg, days, staff, plans) => {
      const today = localDate();
      const posMode = cfg.payment_source === 'pos', guardOn = !!cfg.guard_check; // Dsmart POS: thu ngân làm trên Dsmart POS; không bảo vệ: không cần người ở cổng
      const warnings = [];
      for (const date of days) {
        if (date < today) continue;
        for (const kind of ['sang', 'chieu']) {
          const who = plans.filter((p) => p.date === date && p.kind === kind).map((p) => staff.find((u) => u.id === p.staff_id)).filter(Boolean);
          if (!posMode && !who.some((u) => u.role === 'cashier' || u.role === 'cashier_gate')) warnings.push({ date, kind, missing: 'cashier' });
          if (guardOn && !who.some((u) => u.role === 'gate' || u.role === 'cashier_gate')) warnings.push({ date, kind, missing: 'gate' });
        }
      }
      return warnings;
    };
    s.get('/plans', async (req) => {
      const sc = scopeOf(req);
      const days = weekOf(String(req.query.weekStart || ''));
      const staff = db.prepare(`SELECT * FROM staff WHERE ${sc.w()} AND role IN ('cashier','gate','cashier_gate') AND active = 1 ORDER BY id`).all(...sc.args);
      const plans = db.prepare(`SELECT * FROM shift_plans WHERE ${sc.w()} AND date BETWEEN ? AND ?`).all(...sc.args, days[0], days[6]);
      if (!sc.all) return { storeId: sc.id, days, staff: staff.map(userView), plans: plans.map((p) => ({ staffId: p.staff_id, date: p.date, kind: p.kind })), warnings: planWarnings(getStoreConfig(db, sc.id).cfg, days, staff, plans) };
      const cfgs = byStoreId('SELECT store_id, payment_source, guard_check, checkout_mode FROM store_config');
      return { days, stores: allStores().filter((x) => x.enabled).map((x) => {
        const cfg = cfgs[x.id] || getStoreConfig(db, x.id).cfg, st = staff.filter((u) => u.store_id === x.id), pl = plans.filter((p) => p.store_id === x.id && st.some((u) => u.id === p.staff_id));
        const pos = cfg.payment_source === 'pos' || cfg.checkout_mode === 'basket', noGate = !cfg.guard_check || cfg.checkout_mode === 'basket'; // cùng quy tắc isPos/noGuard ở giao diện
        const missing = planWarnings(cfg, days, st, pl).filter((w) => (w.missing === 'gate' ? !noGate : !pos));
        return { storeId: x.id, name: x.name, staff: st.length, perDay: days.map((d) => pl.filter((p) => p.date === d).length), required: !(pos && noGate), missing: new Set(missing.map((w) => w.date + w.kind)).size };
      }) };
    });
    s.put('/plans', async (req) => {
      const storeId = storeOf(req);
      const { staffId, date, kind } = req.body || {};
      const u = db.prepare('SELECT * FROM staff WHERE id = ? AND store_id = ?').get(String(staffId || ''), storeId);
      if (!u) throw notFound('USER_NOT_FOUND', 'Nhân viên không thuộc chi nhánh này');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw bad('BAD_DATE', 'Ngày không hợp lệ');
      if (kind === null || kind === undefined || kind === '') db.prepare('DELETE FROM shift_plans WHERE store_id=? AND staff_id=? AND date=?').run(storeId, u.id, date);
      else {
        if (!['sang', 'chieu'].includes(kind)) throw bad('BAD_KIND', 'Ca không hợp lệ');
        db.prepare('INSERT INTO shift_plans(store_id,staff_id,date,kind) VALUES(?,?,?,?) ON CONFLICT(store_id,staff_id,date) DO UPDATE SET kind=excluded.kind').run(storeId, u.id, date, kind);
      }
      return { ok: true };
    });

    // ---------------- A09 Kiểm tra ngẫu nhiên ----------------
    s.get('/random-check', async (req) => {
      const sc = scopeOf(req);
      const since = new Date(Date.now() - 7 * 86400_000).toISOString();
      const chk = byStoreId(`SELECT store_id, COUNT(*) checks, COALESCE(SUM(CASE WHEN result='mismatch' THEN 1 ELSE 0 END),0) mismatches FROM exit_checks WHERE ${sc.w()} AND created_at >= ? GROUP BY store_id`, ...sc.args, since);
      const paid = byStoreId(`SELECT store_id, COUNT(*) n FROM transactions WHERE ${sc.w()} AND status='paid' AND paid_at >= ? GROUP BY store_id`, ...sc.args, since);
      const last = (transactions, checks, mismatches) => ({ transactions, checks, mismatches, mismatchRate: checks ? mismatches / checks : 0 });
      const one = (row) => { const c = storeRow(row).config; return { storeId: row.id, guard: c.guardCheck && c.checkoutMode !== 'basket',
        rules: { rate: c.randomCheckRate, firstTime: c.rateFirstTime, highValue: c.rateHighValue, threshold: c.highValueThreshold }, last7: last(paid[row.id]?.n || 0, chk[row.id]?.checks || 0, chk[row.id]?.mismatches || 0) }; };
      if (!sc.all) return one(db.prepare('SELECT * FROM stores WHERE id = ?').get(sc.id));
      const stores = allStores().filter((x) => x.enabled || chk[x.id]).map((x) => ({ name: x.name, ...one(x) }));
      const sum = (o, k) => Object.values(o).reduce((a, x) => a + x[k], 0);
      return { stores, last7: last(sum(paid, 'n'), sum(chk, 'checks'), sum(chk, 'mismatches')) };
    });

    // ---------------- A10 Đối soát ----------------
    const shiftsOn = (sc, date) => db.prepare(`SELECT sh.*, st.name FROM shifts sh JOIN staff st ON st.id = sh.staff_id WHERE ${sc.w('sh.store_id')} AND ${sqlLocalDate('sh.started_at')} = ? ORDER BY sh.started_at`).all(...sc.args, date)
      .map((sh) => ({ id: sh.id, storeId: sh.store_id, staffId: sh.staff_id, name: sh.name, kind: sh.kind, startedAt: sh.started_at, endedAt: sh.ended_at, open: !sh.ended_at,
        systemCash: sh.ended_at ? sh.system_cash : shiftStats(db, sh).cash, countedCash: sh.counted_cash, diff: sh.diff, note: sh.note }));
    const transfersOn = (sc, date) => db.prepare(`SELECT p.store_id, p.amount, p.provider, t.transfer_content content, t.id FROM payments p JOIN transactions t ON t.id = p.transaction_id
        WHERE ${sc.w('p.store_id')} AND p.method = 'qr_transfer' AND p.voided_at IS NULL AND p.collected_at >= ? AND p.collected_at < ? ORDER BY p.id`).all(...sc.args, ...dayRange(date));
    /** So chuyển khoản trong hệ thống với sao kê (dòng statements mới nhất của ngày, có thể chưa có). */
    const matchTransfers = (rows, stmt) => {
      const sys = rows.map(({ store_id, provider, ...x }) => x);
      const own = rows.filter((p) => p.provider !== 'pos').length; // khoản BRG tự thu theo quy trình cũ, không tính khoản Dsmart POS báo sang
      const lines = stmt ? JSON.parse(stmt.lines) : null;
      let transfer = { systemTotal: sys.reduce((a, x) => a + x.amount, 0), count: sys.length, own, statement: null };
      if (lines) {
        const used = new Set(); const matched = []; const onlySystem = [];
        for (const p of sys) {
          const key = normCode(p.content);
          const i = lines.findIndex((l, idx) => !used.has(idx) && money(l.amount) === p.amount && normCode(l.content).includes(key));
          if (i >= 0) { used.add(i); matched.push(p); } else onlySystem.push(p);
        }
        const onlyStatement = lines.filter((_, idx) => !used.has(idx));
        transfer.statement = { uploadedAt: stmt.created_at, total: lines.reduce((a, l) => a + money(l.amount), 0), lines: lines.length, matched: matched.length, onlySystem, onlyStatement };
      }
      return transfer;
    };
    const reconcile = (storeId, date) => {
      const sc = oneStore(storeId);
      return { storeId, date, shifts: shiftsOn(sc, date), transfer: matchTransfers(transfersOn(sc, date), db.prepare('SELECT * FROM statements WHERE store_id = ? AND date = ? ORDER BY id DESC LIMIT 1').get(storeId, date)) };
    };
    s.get('/reconcile', async (req) => {
      const sc = scopeOf(req); const date = String(req.query.date || localDate());
      if (!sc.all) return reconcile(sc.id, date);
      const names = storeNames(), shifts = shiftsOn(sc, date), sys = transfersOn(sc, date);
      const stmts = Object.fromEntries(db.prepare('SELECT * FROM statements WHERE date = ? ORDER BY id').all(date).map((x) => [x.store_id, x])); // dòng sau (mới hơn) thay dòng trước
      const stores = allStores().map((x) => { const t = matchTransfers(sys.filter((p) => p.store_id === x.id), stmts[x.id]); return { storeId: x.id, name: x.name, enabled: !!x.enabled, systemTotal: t.systemTotal, count: t.count, own: t.own,
        statement: t.statement ? { total: t.statement.total, differs: t.statement.onlySystem.length + t.statement.onlyStatement.length } : null }; }).filter((x) => x.enabled || x.count || x.statement);
      return { date, shifts: shifts.map((x) => ({ ...x, storeName: names[x.storeId] })), stores };
    });
    s.post('/reconcile/statement', async (req) => {
      const storeId = storeOf(req);
      const date = String(req.body?.date || localDate());
      const raw = req.body?.lines;
      if (!Array.isArray(raw) || !raw.length || raw.length > 5000) throw bad('BAD_STATEMENT', 'Sao kê không hợp lệ');
      const lines = raw.map((l) => ({ amount: money(l.amount), content: String(l.content || '').slice(0, 200) })).filter((l) => l.amount > 0);
      db.prepare('INSERT INTO statements(store_id,date,lines,uploaded_by,created_at) VALUES(?,?,?,?,?)').run(storeId, date, JSON.stringify(lines), req.user.id, nowIso());
      audit(db, { storeId, actorType: 'admin', actorId: req.user.id, action: 'statement.uploaded', data: { date, lines: lines.length } });
      return reconcile(storeId, date);
    });

    // ---------------- A11 Mã quét không tìm thấy ----------------
    s.get('/unknown-barcodes', async (req) => {
      const sc = scopeOf(req); const names = storeNames();
      const status = req.query.status ? String(req.query.status) : null;
      const rows = db.prepare(`SELECT * FROM unknown_barcodes WHERE ${sc.w()} ${status ? 'AND status = ?' : "AND status != 'resolved'"} ORDER BY count DESC, last_seen DESC LIMIT 200`)
        .all(...sc.args, ...(status ? [status] : []));
      return { items: rows.map((r) => ({ storeId: r.store_id, storeName: names[r.store_id], barcode: r.barcode, count: r.count, lastSeen: r.last_seen, status: r.status })) };
    });
    s.put('/unknown-barcodes', async (req) => {
      const storeId = storeOf(req);
      const status = req.body?.status;
      if (!['new', 'reported', 'resolved'].includes(status)) throw bad('BAD_STATUS', 'Trạng thái không hợp lệ');
      const r = db.prepare('UPDATE unknown_barcodes SET status = ? WHERE store_id = ? AND barcode = ?').run(status, storeId, String(req.body?.barcode || ''));
      if (!r.changes) throw notFound();
      return { ok: true };
    });

    // ---------------- Nhật ký ----------------
    s.get('/audit', async (req) => {
      if (req.user.role === 'branch_admin' && !req.user.store_id) throw forbidden('NO_STORE', 'Tài khoản chưa gắn chi nhánh');
      const storeId = req.user.role === 'branch_admin' ? req.user.store_id : (req.query.storeId ? String(req.query.storeId).toUpperCase() : null);
      const limit = Math.min(200, Math.max(1, Math.floor(Number(req.query.limit)) || 60));
      // Lọc trên toàn bộ nhật ký, không chỉ các dòng mới nhất. before: mã dòng cuối của trang trước, để xem tiếp.
      const where = ['1=1'], args = [];
      const add = (sql, ...a) => { where.push(sql); args.push(...a); };
      if (storeId) add('store_id = ?', storeId);
      if (['admin', 'staff', 'customer', 'system'].includes(req.query.kind)) add('actor_type = ?', req.query.kind);
      if (req.query.action) add('action = ?', String(req.query.action).slice(0, 60));
      const day = (v) => { const t = /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? Date.parse(`${v}T00:00:00+07:00`) : NaN; if (!Number.isFinite(t)) throw bad('BAD_DATE', 'Ngày không hợp lệ'); return t; };
      if (req.query.from) add('ts >= ?', new Date(day(req.query.from)).toISOString());
      if (req.query.to) add('ts < ?', new Date(day(req.query.to) + 86400_000).toISOString());
      const q = String(req.query.q || '').trim().slice(0, 60);
      if (q) {
        const like = `%${q.replace(/[%_[\]]/g, '_').toLowerCase()}%`;
        const codes = String(req.query.actions || '').split(',').filter((x) => /^[a-z0-9_.]{1,60}$/.test(x)).slice(0, 100); // trang quản trị gửi mã của các hành động có tên tiếng Việt khớp ô tìm
        add(`(LOWER(actor_id) LIKE ? OR LOWER(entity_id) LIKE ? OR action LIKE ?${codes.length ? ` OR action IN (${codes.map(() => '?').join(',')})` : ''})`, like, like, like, ...codes);
      }
      const before = Math.floor(Number(req.query.before)); if (before > 0) add('id < ?', before);
      const found = db.prepare(`SELECT * FROM audit_events WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...args, limit + 1);
      const rows = found.slice(0, limit);
      return { next: found.length > limit ? rows.at(-1).id : null, events: rows.map((r) => ({ id: r.id, ts: r.ts, storeId: r.store_id, actorType: r.actor_type, actorId: r.actor_id, action: r.action, entity: r.entity, entityId: r.entity_id, data: r.data ? JSON.parse(r.data) : null })) };
    });
  });
}
