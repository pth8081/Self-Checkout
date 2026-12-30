# Lịch sử phiên bản

Quy tắc đánh số: `chính.phụ`. Số sau chạy từ 0 đến 9, qua 9 thì số trước tăng 1 và số sau về 0 (1.0, 1.1 ... 1.9, 2.0 ... 2.9, 3.0 ...). Tăng bằng `npm run version:bump -- "ghi chú"`.

## 7.5 (2026-12-30)

- Tăng tốc hai API của Dsmart POS (lấy giỏ, báo thanh toán) và các trang quản trị khi có nhiều đơn; dọn dữ liệu cũ không còn làm máy chủ đứng

## 7.4 (2026-12-29)

- Bill và doanh thu tính vào ngày thu ngân quét mã giỏ, kể cả khi Dsmart POS báo thanh toán muộn sang ngày khác

## 7.3 (2026-12-29)

- Khóa sửa giỏ 5 phút sau khi thu ngân quét mã; ghi rõ doanh thu trên trang Báo cáo là số tham khảo; nhật ký thao tác giữ tối thiểu 24 tháng

## 7.2 (2026-12-29)

- Sửa trường amountMatches trả về cho Dsmart POS: lần báo thanh toán đầu tiên luôn báo sai là số tiền không khớp

## 7.1 (2026-12-29)

- Xử lý 9 lỗ hổng mức trung bình: đếm giao dịch theo đơn, hàng thêm chỉ tính trên đơn có danh sách hàng, bắt buộc và cảnh báo khóa API, lọc toàn bộ nhật ký, nhập lại mật khẩu khi đổi Mã điểm hoặc thời hạn lưu, khóa chức năng cũ ở giỏ QR; sửa lỗi thiếu 1 đơn vị khi bấm + lúc mất mạng

## 7.0 (2026-12-29)

- Chặn khách bị thu hai lần khi báo thanh toán muộn; lưu báo thanh toán bị từ chối; tab Cần xử lý ở Đơn Dsmart POS (thu thấp bất thường, thu hai lần, đã quét chưa báo thanh toán); đổi Mã điểm không làm hỏng giỏ đang chờ

## 6.9 (2026-12-26)

- Thêm lựa chọn Toàn chuỗi cho 7 màn hình quản trị (Hôm nay, Giao dịch, Đơn Dsmart POS, Nhân viên & ca, Kiểm tra ngẫu nhiên, Đối soát, Mã không tìm thấy), mở sẵn Toàn chuỗi khi vào lần đầu

## 6.8 (2026-12-26)

- Đưa lại khảo sát hài lòng và nhóm tuổi (đã gỡ sau bản 6.7), bỏ hẳn chấm 5 sao; sửa ô doanh thu sát mép ở trang Báo cáo trên điện thoại

## 6.7 (2026-12-26)

- Khảo sát hài lòng sau thanh toán (hài lòng / chưa hài lòng kèm nhận xét, nhóm tuổi) và trang quản trị Đánh giá khách hàng, thay cho chấm sao

## 6.6 (2026-12-26)

- Trang quản trị chia subtab, thẻ thu gọn trên điện thoại

## 6.5 (2026-12-23)

- Đơn vị tính và hàng cân ký theo API giá 1.5: hiện đơn vị cạnh giá; hàng đơn vị Kg vẫn vào giỏ, hiện giá 1 kg và tính tiền tại quầy, không cộng vào tạm tính

## 6.4 (2026-12-23)

- Sửa lỗi máy chủ không khởi động được sau khi cài bằng npm ci --omit=dev (bản 5.4 đến 6.3); deploy/update.sh chạy được với SQL Server, không bị kẹt ở git pull, chỉ cài lại thư viện khi cần và tự kiểm tra đúng bản

## 6.3 (2026-12-23)

- Sửa tài liệu Dsmart POS cho khớp luồng 2 lệnh; quy định gửi lại barcode với mặt hàng chưa có giá; nút đồng bộ báo đúng khi đang dùng API giá

## 6.2 (2026-12-23)

- Sửa lỗi app chỉ hiện giá thường: lấy giá khuyến mại theo API giá 1.4 (giaApDung, coKhuyenMai là 1/0)

## 6.1 (2026-12-17)

- Viết lại tài liệu API và nghiệp vụ theo phản hồi Dsmart POS: chỉ 2 lệnh

## 6.0 (2026-12-11)

- Đổi màu tài liệu API Dsmart POS sang xanh nhạt

## 5.9 (2026-12-01)

- Viết lại tài liệu nghiệp vụ theo mẫu Tổng hợp tích hợp; sửa chữ hộp thoại Nhả giỏ

## 5.8 (2026-12-01)

- Viết lại tài liệu nghiệp vụ Dsmart POS theo hướng nghiệp vụ, bỏ chi tiết API

## 5.7 (2026-12-01)

- Tài liệu API đối tác: ghi rõ API để Dsmart POS gửi và cập nhật link hóa đơn

## 5.6 (2026-12-01)

- Tài liệu API đối tác: link hóa đơn do Dsmart POS tạo và gửi sang, BRG không tự tra cứu

## 5.5 (2026-12-01)

- Tài liệu API gửi đối tác bản 1.5: yêu cầu link hóa đơn gắn đúng bill để khách tự khai báo

## 5.4 (2026-11-30)

- Xuất PDF mã QR chi nhánh (2 bố cục), thay cảnh báo đồng bộ POS chậm bằng trạng thái tra giá

## 5.3 (2026-11-29)

- Chuẩn bị triển khai: kiểm tra APP_SECRET trong update.sh, cờ --reset-2fa, tài liệu và file mẫu triển khai

## 5.2 (2026-11-29)

- Lấy giỏ bằng khóa của chi nhánh khác trả 404 như các lệnh khác; tài liệu API gửi đối tác bản 1.4

## 5.1 (2026-11-29)

- Luân chuyển khóa API, hiện link API gửi đối tác, sửa trang cấu hình giỏ hàng trên điện thoại, sửa chữ in đậm trong khung thông báo, thêm quy tắc review code

## 5.0 (2026-11-15)

- Thông báo giá chỉ mang tính tham khảo trên app khách (quét, giỏ hàng, mã QR, sau thanh toán)

## 4.9 (2026-11-14)

- Cấu hình thời gian và giới hạn giỏ hàng: chung toàn chuỗi và riêng từng siêu thị

## 4.8 (2026-11-14)

- Trang Chi nhánh: lọc theo trạng thái Scan & Checkout và Giỏ QR cho Dsmart POS

## 4.7 (2026-11-14)

- Tra giá theo cả 3 mã đối tác ánh xạ: maHang, maVach, dsMaVach

## 4.6 (2026-11-14)

- Tra giá chỉ theo maVach và maDiem như đối tác xác nhận (bỏ thử maHang)

## 4.5 (2026-11-14)

- Tra giá bằng maHang chỉ là lần thử phụ: lỗi ở lần thử phụ không báo lỗi hệ thống giá

## 4.4 (2026-11-14)

- Tra giá theo cả maVach và maHang (mã nội bộ in trên nhãn hàng)

## 4.3 (2026-11-14)

- Bỏ đồng bộ bảng mã hàng và giá về trình duyệt khách hàng (hoàn lại bản 4.1); giá luôn tra trực tiếp từ máy chủ

## 4.2 (2026-11-14)

- App khách tự cập nhật ngầm (không hỏi) khi giỏ trống

## 4.1 (2026-11-14)

- Bảng mã hàng và giá lưu trên điện thoại khách: tra giá tức thì, giá tạm tính khi mất mạng

## 4.0 (2026-11-13)

- Ràng buộc UNIQUE (cửa hàng, mã đơn Dsmart POS) ở tầng CSDL, kiểm tra dữ liệu trùng khi khởi động

## 3.9 (2026-11-12)

- Rà soát an ninh vòng 2: passkey cần nhập lại mật khẩu, chống ReDoS email, đăng xuất nhân viên thu hồi token, siết hoàn trả/link/mã đơn, cấu hình mặc định an toàn hơn

## 3.8 (2026-11-12)

- Làm rõ API Dsmart POS: thanh toán nhiều hình thức, hoàn theo sku, mẫu link giao dịch

## 3.7 (2026-11-12)

- Xử lý việc bảo mật còn tồn: nhập lại mật khẩu cho thao tác nhạy cảm, link bill có hạn 180 ngày, luôn còn quản trị chuỗi, kiểm tra email nhân viên, quản trị chi nhánh tự quản lý passkey và 2 bước, cảnh báo khóa POS dùng cho mọi chi nhánh; cập nhật tài liệu tích hợp POS

## 3.6 (2026-11-12)

- Bảo mật đợt 3: CSP và header chống nhúng khung, giới hạn CBOR, bỏ thời gian phản hồi trong kiểm tra API giá, dọn mã thừa (21 ảnh PNG, dòng void, currency), 4 thư viện giao diện chuyển sang devDependencies, cập nhật hướng dẫn triển khai và Nginx mẫu

## 3.5 (2026-11-12)

- Bảo mật đợt 2: mã đơn Dsmart theo cửa hàng, mã giỏ có mã chi nhánh và ngẫu nhiên mật mã, trần số tiền, ghi nhận thanh toán đến sau khi nhả giỏ, bốc thăm kiểm tra cố định, mã hóa và chống dùng lại mã 2 bước, thu hồi token khi đổi mật khẩu/PIN/vai trò, giới hạn gửi mã và bill theo email

## 3.4 (2026-11-12)

- Bảo mật đợt 1: sửa lỗ hổng bỏ qua mã thiết bị (đọc đơn khách đã xóa), bắt buộc APP_SECRET riêng (chỉ BRG_DEV=1 mới chạy thử), chống SSRF cho API giá và SMTP, giới hạn tốc độ trong ứng dụng, trustProxy an toàn, quản trị không vào bằng PIN, chống đo thời gian liệt kê tài khoản, seed/backup/.gitignore an toàn hơn

## 3.3 (2026-11-11)

- Responsive điện thoại: bảng tự xếp thành thẻ trên màn hình hẹp (quản trị, nhân viên, khách), nút không bị bóp chữ; khách thấy thanh toán thành công nhanh hơn (3 giây)

## 3.2 (2026-11-11)

- Trang Chi nhánh trên điện thoại: ô tìm kiếm rộng đủ dùng

## 3.1 (2026-11-11)

- Giao diện luôn sáng trên điện thoại (không đổi sang nền tối theo chế độ tối): khách, nhân viên, quản trị; màn quét hàng dùng nút trắng, khung quét màu cam

## 3.0 (2026-11-11)

- Gỡ hẳn tính năng đồng bộ tồn kho từ API đối tác (không dùng đến): bỏ thẻ cấu hình, API, công việc nền, bảng stock_levels; tự xóa cấu hình và khóa API đã lưu

## 2.9 (2026-11-11)

- Hiện số phiên bản trên web (đăng nhập, menu quản trị, màn khách, đăng nhập nhân viên); bản cũ trước 2.3 tự được thay ngay để thông báo cập nhật hoạt động; nút Đã thanh toán xong chỉ sáng khi Dsmart POS báo thanh toán; đồng bộ tồn kho hiện rõ lỗi theo trang, mã điểm đối tác trả về, tự thử lại khi 401 giữa chừng, nghỉ giữa các trang

## 2.8 (2026-11-11)

- Trang Chi nhánh: chế độ Thu gọn (mặc định), tìm kiếm, nút Mã QR ngay cạnh tên chi nhánh, cột tên cố định khi cuộn ngang

## 2.7 (2026-11-11)

- Sửa trang Tích hợp: danh sách chi nhánh ở ô Kiểm tra thử hiện đúng mã điểm đã nhập, và tự cập nhật sau khi nhập file mã điểm

## 2.6 (2026-11-11)

- Trang Tích hợp: thẻ Tồn kho (API đối tác) đặt ngay dưới thẻ Dsmart POS và có chỉ dẫn

## 2.5 (2026-11-11)

- Mỗi tài khoản quản trị chỉ đăng nhập một thiết bị: đăng nhập mới phải xác nhận và đăng xuất thiết bị đang dùng; bật tắt ở Chính sách bảo mật

## 2.4 (2026-11-11)

- Nút đăng nhập vân tay / Face ID luôn hiện; nếu trình duyệt hoặc địa chỉ http không hỗ trợ thì báo rõ lý do

## 2.3 (2026-11-11)

- Thông báo có phiên bản mới trên trình duyệt (khách, nhân viên, quản trị): kiểm tra định kỳ, nút Cập nhật ngay / Để sau, không tự tải lại trang

## 2.2 (2026-11-11)

- Bảo mật đăng nhập quản trị: mã hình 4 số, đổi/gỡ xác thực 2 bước có xác nhận, chính sách bắt buộc bật tắt được, đăng nhập bằng vân tay / khuôn mặt (passkey WebAuthn)

## 2.1 (2026-11-11)

- Đồng bộ tồn kho từ API tồn kho của đối tác: cấu hình, chạy định kỳ, kiểm tra kết nối, kết quả từng lần, bảng theo chi nhánh, đối chiếu mặt hàng

## 2.0 (2026-11-11)

- Quản trị bắt buộc xác thực 2 bước khi đăng nhập (REQUIRE_ADMIN_2FA); chi nhánh: nhập file, xuất file, tải file mẫu CSV; hộp thoại không đóng khi kéo chuột ra ngoài

## 1.9 (2026-11-11)

- Tên đăng nhập kiểu AD (anh.dp) cho tài khoản quản trị: đặt ở trang Tài khoản hoặc npm run set-username; đăng nhập bằng tên, mã tài khoản hoặc email

## 1.8 (2026-11-11)

- Thêm lệnh npm run rename-account để đổi mã tài khoản (tên đăng nhập), cập nhật cả nhật ký và dữ liệu liên quan

## 1.7 (2026-11-11)

- create-admin --reset: đặt lại mật khẩu và mở khóa tài khoản quản trị đã có

## 1.6 (2026-11-11)

- Giao diện: nút tự xuống dòng khi chữ dài (hết tràn trên điện thoại nhỏ), bỏ dòng hướng dẫn thừa ở trang chủ, rút gọn nhãn nút khách

## 1.5 (2026-11-11)

- API Dsmart POS: GET giỏ thêm idx, sku (SKU_ID); update nhận changes (sku, qty, add/remove); paid chỉ cần sku và qty (không cần giá bán); tài liệu API 1.2 mô tả cấu trúc mã giỏ, nội dung giỏ, nội dung bill

## 1.4 (2026-11-11)

- Sửa nạp .env cho các lệnh (create-admin, import...): bỏ ghi chú cuối dòng như MSSQL_TRUST_CERT=1 # ghi chú

## 1.3 (2026-11-11)

- Sửa lỗi Promise.withResolvers is not a function khi dùng SQL Server trên Node 20

## 1.2 (2026-11-11)

- Hỗ trợ cơ sở dữ liệu SQL Server (DB_DRIVER=mssql, npm run mssql:init); /api/health trả thêm loại CSDL; hướng dẫn triển khai theo SQL Server

## 1.1 (2026-11-10)

- Tra giá theo mã vạch bằng API giá của đối tác; nhập file mã điểm ở trang Tích hợp; mặt hàng chưa có giá vẫn vào giỏ

## 1.0 (2026-11-09)

- Bản đầu tiên đưa đi thử với Dsmart POS: khách quét hàng bằng điện thoại, mã QR ngắn (mã điểm và mã giỏ), Dsmart POS lấy danh sách mặt hàng qua API rồi tính tiền và báo thanh toán về.
- Bill, email, PDF, hoàn trả, hủy, hàng lấy thừa, giỏ hết hạn, giữ dữ liệu và xóa dữ liệu theo yêu cầu của khách.
