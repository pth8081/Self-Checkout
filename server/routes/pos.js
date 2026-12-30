import { nowIso, unauthorized } from '../util.js';
import { hashKey, previewCart, claimCart, orderStatus, orderPaid, orderCancelled, basketPaid, basketCancelled, basketStatus, basketInvoice, basketRefund, basketUpdate } from '../services/pos-api.js';
import { recordKeyReject } from '../services/pos-issues.js';

/** API cho Dsmart POS gọi. Xác thực bằng khóa API trong header X-Api-Key (chuẩn dùng trong tài liệu; vẫn nhận Authorization: Bearer <khóa> cho tương thích). Chỉ dùng qua HTTPS. */
export default async function posRoutes(app) {
  const { db } = app.ctx;
  const ctx = app.ctx;

  app.addHook('preHandler', async (req) => {
    const h = req.headers.authorization || '';
    const key = h.startsWith('Bearer ') ? h.slice(7).trim() : req.headers['x-api-key'];
    if (!key) throw unauthorized('NO_API_KEY', 'Thiếu khóa API (Authorization: Bearer <khóa>)');
    // Khóa đang luân chuyển còn dùng được đến `expires_at` (thời gian chuyển tiếp), sau đó tự vô hiệu.
    const row = db.prepare('SELECT * FROM integration_keys WHERE key_hash = ? AND active = 1 AND (expires_at IS NULL OR expires_at > ?)').get(hashKey(String(key)), nowIso());
    if (!row && req.method === 'POST' && /\/baskets\/[^/]+\/paid$/.test(req.url.split('?')[0])) {
      const old = db.prepare('SELECT * FROM integration_keys WHERE key_hash = ?').get(hashKey(String(key)));
      if (old) { try { recordKeyReject(ctx, old, req.params.code, req.body || {}); } catch (x) { console.error('Không lưu được lần báo thanh toán bị từ chối:', x.message); } }
    }
    if (!row) throw unauthorized('BAD_API_KEY', 'Khóa API không đúng hoặc đã bị thu hồi');
    const at = nowIso(); // chỉ để xem "Dùng gần nhất": ghi tối đa mỗi phút một lần, không ghi CSDL ở mọi lần gọi
    if (!row.last_used_at || Date.parse(at) - Date.parse(row.last_used_at) >= 60_000) db.prepare('UPDATE integration_keys SET last_used_at = ? WHERE id = ?').run(at, row.id);
    req.scope = { keyId: row.id, name: row.name, storeId: row.store_id };
  });

  app.get('/v1/health', async (req) => ({ ok: true, key: req.scope.name, storeScope: req.scope.storeId || 'all' }));
  app.get('/v1/carts/:code', async (req) => ({ cart: previewCart(ctx, req.scope, req.params.code) }));
  app.post('/v1/carts/:code/claim', async (req) => claimCart(ctx, req.scope, req.params.code, req.body || {}));
  // Giỏ QR: Dsmart POS báo theo mã giỏ có trong mã QR
  app.get('/v1/baskets/:code', async (req) => basketStatus(ctx, req.scope, req.params.code, req.query || {}));
  app.post('/v1/baskets/:code/paid', async (req) => basketPaid(ctx, req.scope, req.params.code, req.body || {}));
  app.post('/v1/baskets/:code/invoice', async (req) => basketInvoice(ctx, req.scope, req.params.code, req.body || {}));
  app.post('/v1/baskets/:code/update', async (req) => basketUpdate(ctx, req.scope, req.params.code, req.body || {}));
  app.post('/v1/baskets/:code/refund', async (req) => basketRefund(ctx, req.scope, req.params.code, req.body || {}));
  app.post('/v1/baskets/:code/cancelled', async (req) => basketCancelled(ctx, req.scope, req.params.code, req.body || {}));
  app.get('/v1/orders/:ref', async (req) => orderStatus(ctx, req.scope, req.params.ref));
  app.post('/v1/orders/:ref/paid', async (req) => orderPaid(ctx, req.scope, req.params.ref, req.body || {}));
  app.post('/v1/orders/:ref/cancelled', async (req) => orderCancelled(ctx, req.scope, req.params.ref, req.body || {}));
}
