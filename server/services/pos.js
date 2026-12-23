// Adapter Dsmart POS. Hiện dùng bản giả lập đọc bảng pos_products (đóng vai hệ thống Dsmart POS thật).
// Khi nối Dsmart POS thật: viết adapter khác có cùng giao diện và chọn trong settings.pos.adapter.
import { nowIso } from '../util.js';
import { priceConfig } from './price-api.js';

export function createMockPos(db) {
  const read = db.prepare('SELECT store_id,sku,barcode,name,price,stock,unit,active,age_restricted,promo_min_qty,promo_off FROM pos_products WHERE store_id = ?');
  const up = db.prepare(`INSERT INTO product_cache (store_id,sku,barcode,name,price,stock,unit,active,age_restricted,promo_min_qty,promo_off,synced_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(store_id,sku) DO UPDATE SET barcode=excluded.barcode,name=excluded.name,price=excluded.price,stock=excluded.stock,
      unit=excluded.unit,active=excluded.active,age_restricted=excluded.age_restricted,promo_min_qty=excluded.promo_min_qty,
      promo_off=excluded.promo_off,list_price=NULL,synced_at=excluded.synced_at`);

  return {
    name: 'mock',
    /** Đồng bộ giá/tồn kho một chi nhánh từ Dsmart POS vào bộ nhớ đệm. */
    sync(storeId) {
      const ts = nowIso();
      let n = 0;
      // Đang dùng API giá: danh mục nhập sẵn không được ghi đè giá đã tra (sẽ mất giá khuyến mại và làm API không được gọi).
      if (priceConfig(db).enabled) return { storeId, synced: 0, at: ts };
      db.transaction(() => { for (const p of read.all(storeId)) { up.run(p.store_id, p.sku, p.barcode, p.name, p.price, p.stock, p.unit, p.active, p.age_restricted, p.promo_min_qty, p.promo_off, ts); n++; } })();
      return { storeId, synced: n, at: ts };
    },
    syncAll() {
      return db.prepare('SELECT id FROM stores').all().map((s) => this.sync(s.id));
    },
    /** Tra theo mã vạch trong bộ nhớ đệm (nhanh, dùng khi quét). */
    lookup(storeId, variants) {
      // Cùng mã vạch có thể có hai dòng khác sku (danh mục cũ và API giá): lấy dòng cập nhật gần nhất
      const q = db.prepare('SELECT * FROM product_cache WHERE store_id = ? AND barcode = ? ORDER BY synced_at DESC');
      const bySku = db.prepare('SELECT * FROM product_cache WHERE store_id = ? AND sku = ?');
      for (const v of variants) {
        const row = q.get(storeId, v) || bySku.get(storeId, v); // mã quét được có thể là mã hàng nội bộ (sku)
        if (row) return row;
      }
      return null;
    },
    /** Giá/tồn kho hiện tại từ nguồn Dsmart POS (dùng khi khóa giỏ để kiểm tra lại). */
    current(storeId, skus) {
      const q = db.prepare('SELECT * FROM pos_products WHERE store_id = ? AND sku = ?');
      const map = new Map();
      for (const sku of skus) { const r = q.get(storeId, sku); if (r) map.set(sku, r); }
      return map;
    },
    lastSync(storeId) {
      return db.prepare('SELECT MAX(synced_at) t FROM product_cache WHERE store_id = ?').get(storeId).t;
    }
  };
}
