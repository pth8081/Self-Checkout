#!/bin/bash
# Cập nhật phiên bản trên máy chủ chạy PM2. Chạy từ thư mục ứng dụng: bash deploy/update.sh
# Dùng SQL Server: tự sao lưu CSDL trước (BACKUP DATABASE), rồi chạy: bash deploy/update.sh --da-sao-luu
set -euo pipefail
cd "$(dirname "$0")/.."
# Đọc một biến trong .env giống cách máy chủ đọc: cho phép khoảng trắng quanh dấu =, bỏ \r, ghi chú cuối dòng và dấu nháy.
env_() { grep -E "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=" .env | tail -n 1 | cut -d= -f2- | tr -d '\r' | sed -E 's/[[:space:]]+#.*$//; s/^[[:space:]]+//; s/[[:space:]]+$//' | tr -d "\"'" || true; }
# Từ bản 3.9 máy chủ KHÔNG khởi động nếu APP_SECRET ngắn hơn 32 ký tự (khóa ngắn bị dò ra). Kiểm tra trước để không làm gián đoạn hệ thống đang chạy.
[ -f .env ] || { echo "DỪNG: không thấy file .env trong $(pwd). Hãy chạy từ thư mục ứng dụng."; exit 1; }
SECRET_=$(env_ APP_SECRET)
if [ "${#SECRET_}" -lt 32 ]; then
  echo "DỪNG: APP_SECRET trong .env phải dài ít nhất 32 ký tự (tạo bằng: openssl rand -hex 32)."
  echo "Lưu ý: đổi APP_SECRET thì khóa API giá, mật khẩu email và mã 2 bước đã lưu không đọc được nữa, phải nhập lại. Xem docs/13-trien-khai.md mục 5."
  exit 1
fi
echo "1/5 Sao lưu CSDL trước khi cập nhật"
DRIVER_=$(env_ DB_DRIVER | tr 'A-Z' 'a-z')
if [ "$DRIVER_" = "mssql" ]; then # npm run backup chỉ dành cho SQLite
  if [ "${1:-}" != "--da-sao-luu" ]; then
    echo "DỪNG: máy chủ dùng SQL Server. Hãy sao lưu bằng BACKUP DATABASE trước (xem hướng dẫn triển khai), rồi chạy: bash deploy/update.sh --da-sao-luu"
    exit 1
  fi
  echo "SQL Server: bỏ qua sao lưu tự động vì bạn xác nhận đã sao lưu."
else
  npm run backup
fi
echo "2/5 Lấy mã mới"
git symbolic-ref -q HEAD >/dev/null || { echo "DỪNG: mã nguồn đang ở một bản cố định, không ở nhánh nào (thường do vừa quay lại bản cũ). Chạy: git checkout -- public/a/sw.js public/c/sw.js public/s/sw.js && git checkout main, rồi chạy lại script."; exit 1; }
MARK_=node_modules/.brg-lock # danh sách thư viện của lần cài gần nhất (phòng khi có người tự git pull trước đó)
LOCK_=$(cat "$MARK_" 2>/dev/null || git hash-object package-lock.json)
git checkout -- public/a/sw.js public/c/sw.js public/s/sw.js # file tự sinh ở bước 4 lần trước, để lại thì git pull bị chặn
git pull --ff-only
# npm ci xóa node_modules rồi tải lại từ Internet: chỉ chạy khi danh sách thư viện đổi hoặc thư viện đang thiếu.
if [ "$LOCK_" = "$(git hash-object package-lock.json)" ] && npm ls --omit=dev >/dev/null 2>&1; then
  echo "3/5 Thư viện không đổi, bỏ qua cài đặt"
else
  echo "3/5 Cài thư viện"; npm ci --omit=dev
fi
git hash-object package-lock.json > "$MARK_"
echo "4/5 Tạo lại service worker"; npm run build:sw
echo "5/5 Khởi động lại (tắt gọn rồi chạy lại, mất khoảng 1 đến 2 giây)"
pm2 restart brg-self-checkout --update-env
PORT_=$(env_ PORT); PORT_=${PORT_:-3000}
WANT_=$(node -p "require('./package.json').version.split('.').slice(0, 2).join('.')") # ví dụ 6.3
HEALTH_=""
for _ in $(seq 1 90); do # chờ tối đa khoảng 3 phút (lần đầu lên bản 7.5 còn tạo chỉ mục trên dữ liệu cũ)
  sleep 2
  HEALTH_=$(curl -fsS -m 5 "http://127.0.0.1:${PORT_}/api/health" 2>/dev/null) && break || HEALTH_=""
done
[ -n "$HEALTH_" ] || { echo "LỖI: ứng dụng chưa trả lời. Xem nhật ký: pm2 logs brg-self-checkout"; exit 1; }
echo "$HEALTH_"
# Từ bản 6.4 số phiên bản này là của tiến trình đang chạy, nên khác nhau nghĩa là chưa khởi động lại được.
case "$HEALTH_" in
  *"\"version\":\"${WANT_}\""*|*"\"version\":\"${WANT_}."*) echo "Xong. Máy chủ đang chạy bản ${WANT_}." ;;
  *) echo "LỖI: mã nguồn là bản ${WANT_} nhưng máy chủ đang chạy bản khác. Kiểm tra PM2 có chạy đúng thư mục $(pwd) không."; exit 1 ;;
esac
