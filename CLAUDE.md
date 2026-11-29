# Quy tắc làm việc trong dự án BRG Scan & Checkout

## Quy tắc bắt buộc về review code
- **Trước khi commit và đưa code lên GitHub (push, tạo PR, merge), phải cho agent review lại phần code vừa viết** để tìm lỗi (đúng/sai logic, hồi quy, thiếu kiểm tra, giao diện điện thoại). Sửa các lỗi thật agent tìm ra, rồi mới commit và push.
- Chỉ nhờ agent đọc diff và báo lỗi đúng/sai nghiệp vụ; báo cáo tóm tắt kết quả review cho người dùng (lỗi nào đã sửa, lỗi nào bỏ qua và vì sao).
- Review xong mới chạy lại test đơn vị (`node --test test/*.test.js`) và e2e liên quan.

## Quy trình git
- Chỉ làm trên nhánh được giao (`claude/pwa-document-framework-m7uqs4`). Chỉ tạo PR và merge vào `main` khi người dùng yêu cầu rõ.
- Mỗi thay đổi có số phiên bản mới: `npm run version:bump -- "<ghi chú>"` (1.0…1.9 rồi 2.0, 3.0…), rồi `node scripts/build-sw.js` sau khi đổi giao diện.
- Commit kết thúc bằng hai dòng `Co-Authored-By` và `Claude-Session` theo hướng dẫn của phiên.

## Ngôn ngữ và thuật ngữ
- Trả lời, giao diện và tài liệu bằng tiếng Việt; chính tả hiện đại ("hóa", "khóa", "hủy").
- Gọi là "mặt hàng" (không dùng "món"); phần mềm đối tác viết đúng **Dsmart POS**.
- Tài liệu gửi đối tác và hướng dẫn dạng file `.docx`, có sơ đồ khớp với bản Markdown. Tài liệu triển khai bỏ phần Nginx và PM2.

## Nghiệp vụ cần nhớ
- API gửi cho Dsmart POS (`/api/pos/v1/baskets/...`) không đổi khi sửa giao diện hoặc cấu hình; giá trên app khách chỉ là tham khảo, số tiền chính xác do Dsmart POS tính.
- Máy chủ ứng dụng không có Internet: mọi tài nguyên (font, thư viện) phải nằm cục bộ, không dùng CDN.
- Việc rủi ro hoặc không hoàn tác được (xóa dữ liệu, gỡ luồng cũ) phải hỏi người dùng xác nhận trước.
