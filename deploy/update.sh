#!/bin/bash
# Cập nhật phiên bản trên máy chủ chạy PM2. Chạy từ thư mục ứng dụng: bash deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."
# Từ bản 3.9 máy chủ KHÔNG khởi động nếu APP_SECRET ngắn hơn 32 ký tự (khóa ngắn bị dò ra). Kiểm tra trước để không làm gián đoạn hệ thống đang chạy.
[ -f .env ] || { echo "DỪNG: không thấy file .env trong $(pwd). Hãy chạy từ thư mục ứng dụng."; exit 1; }
SECRET_=$(grep -E '^APP_SECRET=' .env | cut -d= -f2- | tr -d '\r' | sed -E 's/[[:space:]]+#.*$//' | tr -d '"' | tr -d "'" || true) # bỏ \r (file kiểu Windows) và ghi chú cuối dòng giống cách máy chủ đọc .env
if [ "${#SECRET_}" -lt 32 ]; then
  echo "DỪNG: APP_SECRET trong .env phải dài ít nhất 32 ký tự (tạo bằng: openssl rand -hex 32)."
  echo "Lưu ý: đổi APP_SECRET thì khóa API giá, mật khẩu email và mã 2 bước đã lưu không đọc được nữa, phải nhập lại. Xem docs/13-trien-khai.md mục 5."
  exit 1
fi
echo "1/5 Sao lưu CSDL trước khi cập nhật"; npm run backup
echo "2/5 Lấy mã mới"; git pull --ff-only
echo "3/5 Cài thư viện"; npm ci --omit=dev
echo "4/5 Tạo lại service worker"; npm run build:sw
echo "5/5 Khởi động lại (tắt gọn rồi chạy lại, mất khoảng 1 đến 2 giây)"
pm2 restart brg-self-checkout --update-env
sleep 3
PORT_=$(grep -E '^PORT=' .env | cut -d= -f2); PORT_=${PORT_:-3000}
curl -fsS "http://127.0.0.1:${PORT_}/api/health" && echo && echo "Xong. Số phiên bản ở trên phải là bản bạn vừa cập nhật (xem CHANGELOG.md)."
