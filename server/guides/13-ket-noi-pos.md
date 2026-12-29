---
title: Kết nối Dsmart POS
summary: Cách bật chế độ thu tiền qua Dsmart POS cho chi nhánh, tạo khóa API cho nhà cung cấp Dsmart POS, thử, theo dõi và xử lý sự cố. Chỉ quản trị chuỗi xem.
group: he-thong
order: 40
access: chain
---

# Kết nối Dsmart POS

> **Cách làm chính hiện nay là Giỏ QR cho Dsmart POS.** Khách bấm thanh toán, điện thoại hiện một mã QR chứa mã vạch và số lượng từng mặt hàng. Thu ngân quét mã vào Dsmart POS, Dsmart POS tạo đơn, tính lại giá và thu tiền. Dsmart POS không cần gọi API của BRG. Công tắc "Giỏ QR cho Dsmart POS" ở trang Chi nhánh, bật sẵn cho mọi chi nhánh; tắt đi thì quay lại các luồng cũ bên dưới. Mỗi chi nhánh **bắt buộc có Mã điểm** (mục Tích hợp) mới bật được: mã này được ghi vào mã QR, và **Dsmart POS phải từ chối thanh toán nếu mã điểm không đúng cửa hàng của máy Dsmart POS**; khi Dsmart POS báo thanh toán, BRG Scan & Checkout cũng kiểm tra lại mã điểm và từ chối nếu sai. Đặc tả cho nhà cung cấp Dsmart POS: `docs/api-qr-gio-hang.md`.

Ở chế độ này, **thu ngân quét mã giỏ hàng ngay trong phần mềm Dsmart POS**. Dsmart POS gọi API của BRG để lấy mặt hàng, tính tiền, thu tiền (QR, tiền mặt, thẻ), phát hành hóa đơn điện tử, rồi **báo thanh toán về BRG**. BRG tự xác nhận và cho khách ra. Nhà cung cấp Dsmart POS làm phần gọi API theo tài liệu `docs/api-pos.md` của dự án.

```flow
title: Đưa một chi nhánh sang thu tiền qua POS
direction: down
a[Nhà cung cấp POS dựng xong phần gọi API]
b[Tạo khóa API cho POS ở mục Tích hợp]
c[Gửi nhà cung cấp: tài liệu API, địa chỉ API, khóa]
d[Chạy thử trên bản thử với Giả lập POS và POS thật]
e{Đúng hết các tình huống?}
f[Chuyển chi nhánh thí điểm sang Qua POS]
g[Theo dõi Đơn POS mỗi ngày, đối soát với POS]
h([Mở rộng các chi nhánh khác])
a --> b
b --> c
c --> d
d --> e
e -- Chưa --> d
e -- Đúng --> f
f --> g
g --> h
```

## Các bước

1. **Tạo khóa API** (Tích hợp, thẻ "Dsmart POS gọi vào BRG", **Tạo khóa**): đặt tên theo phần mềm Dsmart POS, chọn **một chi nhánh** (khóa chỉ dùng cho chi nhánh đó) hoặc **tất cả**. Khóa **chỉ hiện một lần**: chép ngay và gửi cho nhà cung cấp Dsmart POS qua kênh an toàn. Khóa có giá trị như mật khẩu vì Dsmart POS dùng nó để xác nhận thanh toán.
2. **Gửi nhà cung cấp Dsmart POS:** tài liệu API (`docs/brg-api-dsmart-pos.docx`), **địa chỉ API** (hiện sẵn trong thẻ, dạng `https://scan.hcrc.vn/api/pos/v1`), và khóa.
3. **Thử trên bản thử** (không thử trên máy chủ đang bán hàng thật):
   - (Chỉ có ở bản thử, không có khi chạy thật.) Trong khối **Công cụ thử nghiệm**, dùng **Giả lập Dsmart POS** để đóng vai Dsmart POS: dán mã giỏ, nhận giỏ, báo thanh toán, báo hủy. Nhờ đó xem trước khách và quản trị sẽ thấy gì.
   - Nhà cung cấp Dsmart POS thử bằng Dsmart POS thật, đối chiếu kết quả với Giả lập. Các tình huống cần thử: giá khác tạm tính, thanh toán bằng QR, tiền mặt, thẻ, khách lấy thêm hoặc bớt hàng, mặt hàng "Chưa có giá", gọi lại cùng mã đơn, mất mạng giữa chừng.
4. **Chuyển chi nhánh sang "Qua Dsmart POS"** (Chi nhánh và tính năng, cột "Thu tiền"). Điều kiện: đã có khóa API dùng được, và **không còn giỏ chờ thu** ở chi nhánh. Nên làm ngoài giờ bán hàng đông.
5. **Thí điểm một quầy**, theo dõi trang **Đơn Dsmart POS** và so với báo cáo bán hàng của Dsmart POS mỗi ngày trước khi mở rộng.

## Theo dõi hằng ngày

Trang **Đơn Dsmart POS** (mỗi chi nhánh) hiện từng đơn và trạng thái. Chú ý:

- **Lệch tiền:** số Dsmart POS khác tạm tính của BRG. Thường do khuyến mãi theo hóa đơn hoặc làm tròn; lệch lớn hoặc lặp lại thì báo nhà cung cấp Dsmart POS.
- **Giỏ QR:** BRG ghi lại lúc thu ngân quét giỏ lần đầu. Quá 10 phút mà chưa có báo thanh toán thì giỏ hiện ở tab **Cần xử lý**. Không cần **Nhả giỏ**: sau khi thu ngân quét mã, khách không sửa được giỏ trong **5 phút** rồi tự mở lại; khi đó khách chưa trả tiền thì bấm **Tiếp tục mua sắm** rồi **Thanh toán** để lấy mã mới.
- **Tab Cần xử lý:** báo thanh toán bị từ chối, có thể thu hai lần, thu thấp bất thường, đã quét ở quầy mà chưa báo thanh toán. Xem cách xử lý ở "Quản lý, đối soát và hủy giao dịch".
- **Chờ lâu** (chỉ ở luồng Dsmart POS nhận giỏ qua API): Dsmart POS đã nhận giỏ nhưng quá 10 phút chưa báo kết quả. Hỏi thu ngân; nếu Dsmart POS sập thì bấm **Nhả giỏ** (ghi lý do) để khách không bị kẹt.
- **Đã hủy sau khi khách ra:** xác minh với Dsmart POS.
- Thẻ "Dsmart POS gọi vào BRG" ở mục Tích hợp hiện thống kê 24 giờ và lần dùng gần nhất của từng khóa. Khóa lâu không dùng ở chi nhánh đang chạy là dấu hiệu Dsmart POS không gọi được.

## Khóa API

- **Thu hồi** ngay khi nghi lộ (nút Thu hồi): Dsmart POS dùng khóa đó sẽ bị từ chối ngay. Tạo khóa mới và gửi lại cho nhà cung cấp.
- Mỗi nhà cung cấp hoặc mỗi chi nhánh một khóa riêng để thu hồi từng cái mà không ảnh hưởng nơi khác.
- Khóa chỉ nên nằm trên máy chủ hoặc dịch vụ trung gian của Dsmart POS. Mọi lần tạo, thu hồi khóa đều ghi nhật ký.

## Khi Dsmart POS gặp sự cố

| Tình huống | Việc cần làm |
|-----------|--------------|
| Giỏ QR: đã quét mã nhưng Dsmart POS gặp sự cố, khách **chưa trả tiền** | Thử quét lại mã đang có. Nếu vẫn không được, khách chờ khoảng **5 phút** kể từ lần quét gần nhất, bấm **Tiếp tục mua sắm** rồi **Thanh toán** để lấy mã mới |
| Giỏ QR: khách **đã trả tiền** nhưng BRG chưa nhận báo thanh toán | Không thu lại, không lấy mã mới. Dsmart POS báo lại sau, BRG vẫn ghi nhận kể cả khi mã đã hết hạn |
| Luồng nhận giỏ qua API: Dsmart POS nhận giỏ, không báo kết quả, khách chờ | Quản lý **Nhả giỏ** ở Đơn Dsmart POS (ghi lý do) |
| Dsmart POS ngừng hoạt động lâu | Chuyển chi nhánh về **Tự thu trong BRG** (Chi nhánh và tính năng). Cần hết giỏ chờ thu: xử lý hoặc nhả các giỏ còn lại trước. Thu ngân dùng app nhân viên của BRG như quy trình thủ công. Khi Dsmart POS ổn, chuyển lại |
| Dsmart POS báo thanh toán cho đơn đã bị nhả giỏ | Giỏ QR: BRG vẫn ghi nhận và đánh dấu để đối soát. Luồng nhận giỏ qua API: BRG từ chối, đối soát tay: kiểm tra khách đã nhận hàng chưa, xử lý với thu ngân và Dsmart POS |
| Nhà cung cấp Dsmart POS đổi hệ thống | Tạo khóa mới, thử lại bằng Giả lập Dsmart POS trước khi bật |

> **Lưu ý:** Ở chế độ Dsmart POS, BRG tin thông báo của Dsmart POS có khóa hợp lệ. Vì vậy **đối soát mỗi ngày giữa đơn BRG và báo cáo Dsmart POS** và bảo mật khóa API là hai việc kiểm soát quan trọng nhất.

## Danh sách kiểm tra trước khi bật cho khách thật

- [ ] Nhà cung cấp Dsmart POS đã thử đủ tình huống ở bản thử và được xác nhận
- [ ] Khóa API riêng cho chi nhánh, đã gửi qua kênh an toàn, không nằm trong ứng dụng ở thiết bị người dùng
- [ ] Máy chủ BRG dùng HTTPS hợp lệ (Dsmart POS gọi qua Internet)
- [ ] Quản lý chi nhánh biết cách xử lý khi Dsmart POS gặp sự cố (bảng trên) và biết số liên hệ của nhà cung cấp Dsmart POS
- [ ] Đã quyết cách đối soát hằng ngày giữa BRG và Dsmart POS và người phụ trách
- [ ] Đã quyết các mục "Điểm cần chốt" mức cao về Dsmart POS (đơn bị bỏ quên, đối soát, lệch tiền)

## Khách lấy thêm hoặc bớt hàng ở quầy

Nếu khách lấy thêm hoặc bớt hàng so với mã QR, Dsmart POS nên gọi lệnh **cập nhật đơn đang tính** mỗi lần thu ngân chỉnh đơn. Điện thoại khách hiện thẻ "Thu ngân đã cập nhật đơn tại quầy" liệt kê mặt hàng thêm, bớt, đổi số lượng. Sau khi thanh toán, điện thoại hiện "Thực mua" và thẻ "Đơn ở quầy khác giỏ bạn đã quét". Trong chi tiết giao dịch, quản trị thấy mục "Khác với giỏ khách quét". Chi tiết cho đơn vị Dsmart POS ở tài liệu `brg-tich-hop-pos.docx`, mục 7.

### Khách quét 8 nhưng lấy 10 (hàng thừa không quét)

BRG không tự biết được hàng khách chưa quét; chỉ thu ngân ở quầy phát hiện được. Khi thu ngân thêm hai mặt hàng vào đơn Dsmart POS và báo thanh toán đủ 10 mặt hàng, BRG tự ghi nhận chênh lệch: khách thấy "Thêm 2", chi tiết giao dịch có mục "Khác với giỏ khách quét", báo cáo và trang Hôm nay có "Giao dịch có hàng thêm", "Số hàng thêm ở quầy", "Giá trị hàng thêm". Hãy theo dõi tỷ lệ này theo cửa hàng; vẫn cần kiểm kê định kỳ vì hàng không ai quét sẽ không xuất hiện trong số liệu.
