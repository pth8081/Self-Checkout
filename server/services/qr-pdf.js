// Xuất file PDF mã QR vào chi nhánh (khách quét để mở app đúng chi nhánh), có tên chi nhánh in bên dưới mã.
// Hai bố cục: 'page' = mỗi chi nhánh một trang A4 (mã to, dán ở cổng vào); 'grid' = 6 mã mỗi trang (2 cột x 3 hàng, viền nét đứt để cắt rời).
import fs from 'node:fs';
import PDFDocument from 'pdfkit';
import qrcode from '../../public/shared/vendor/qrcode.js'; // bản cục bộ dùng chung với giao diện: máy chủ cài --omit=dev không có gói npm này

const FONT = new URL('../assets/fonts/', import.meta.url);
const font = (n) => fs.readFileSync(new URL(n, FONT));

/** Vẽ mã QR bằng các ô vuông vector (không cần ảnh) vào vị trí x, y với cạnh `size`. */
function drawQr(doc, text, x, y, size) {
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(); const quiet = 2; const cell = size / (n + quiet * 2);
  doc.save().rect(x, y, size, size).fill('#ffffff');
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) doc.rect(x + (c + quiet) * cell, y + (r + quiet) * cell, cell + 0.2, cell + 0.2).fill('#0b0f14');
  doc.restore();
}

/** Chọn cỡ chữ lớn nhất (không nhỏ hơn min) để tên vừa trong `width` và tối đa `maxLines` dòng. */
function fitText(doc, text, width, max, min, maxLines) {
  let size = max;
  for (; size > min; size -= 1) { doc.fontSize(size); if (doc.heightOfString(text, { width }) <= size * 1.25 * maxLines) break; }
  return size;
}

export const storeUrl = (origin, id) => `${origin.replace(/\/$/, '')}/c/?s=${encodeURIComponent(id)}`;

/** stores: [{ id, name }]. Trả về Buffer PDF. */
export function storeQrPdf(stores, { layout = 'page', origin }) {
  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: false, info: { Title: 'Mã QR chi nhánh', Author: 'BRG Scan & Checkout' } });
  doc.registerFont('r', font('DejaVuSans.ttf')); doc.registerFont('b', font('DejaVuSans-Bold.ttf'));
  const chunks = []; doc.on('data', (c) => chunks.push(c));
  const done = new Promise((res, rej) => { doc.on('end', () => res(Buffer.concat(chunks))); doc.on('error', rej); });
  const host = origin.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const PW = 595.28, PH = 841.89;

  if (layout === 'grid') {
    const M = 28, cw = (PW - M * 2) / 2, ch = (PH - M * 2) / 3;
    stores.forEach((s, i) => {
      const k = i % 6;
      if (k === 0) doc.addPage();
      const x = M + (k % 2) * cw, y = M + Math.floor(k / 2) * ch;
      doc.save().dash(3, { space: 3 }).lineWidth(0.6).strokeColor('#9ca3af').rect(x, y, cw, ch).stroke().undash().restore();
      const qs = 160; drawQr(doc, storeUrl(origin, s.id), x + (cw - qs) / 2, y + 22, qs);
      doc.font('b').fillColor('#111827'); const fs = fitText(doc, s.name, cw - 24, 14, 8, 2);
      doc.fontSize(fs).text(s.name, x + 12, y + 22 + qs + 12, { width: cw - 24, align: 'center' });
      doc.font('r').fontSize(8).fillColor('#9ca3af').text(`Mã chi nhánh ${s.id}`, x + 12, y + ch - 20, { width: cw - 24, align: 'center' });
    });
  } else {
    stores.forEach((s) => {
      doc.addPage();
      doc.font('b').fontSize(12).fillColor('#9ca3af').text('BRG Scan & Checkout', 0, 58, { width: PW, align: 'center', characterSpacing: 1.5 });
      const qs = 350, qx = (PW - qs) / 2, qy = 110;
      doc.save().lineWidth(3).strokeColor('#1f2430').roundedRect(qx - 16, qy - 16, qs + 32, qs + 32, 14).stroke().restore();
      drawQr(doc, storeUrl(origin, s.id), qx, qy, qs);
      doc.font('b').fillColor('#111827'); const fs = fitText(doc, s.name, PW - 100, 32, 16, 2);
      const ny = qy + qs + 44;
      doc.fontSize(fs).text(s.name, 50, ny, { width: PW - 100, align: 'center' });
      doc.font('r').fontSize(14).fillColor('#4b5563').text('Quét mã bằng camera điện thoại để mua sắm tự phục vụ', 50, doc.y + 14, { width: PW - 100, align: 'center' });
      doc.font('r').fontSize(10).fillColor('#9ca3af').text(`Mã chi nhánh ${s.id} · ${host}`, 50, PH - 60, { width: PW - 100, align: 'center' });
    });
  }
  doc.end();
  return done;
}
