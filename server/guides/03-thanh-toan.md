---
title: Quy trình thanh toán
summary: Khóa giỏ, thu tiền mặt, thu chuyển khoản QR, đổi cách trả, xử lý chuyển khoản sai và hóa đơn điện tử.
group: nghiep-vu
order: 30
access: all
---

# Quy trình thanh toán tại quầy

> **Luồng hiện hành là "Giỏ QR cho Dsmart POS"** (bật sẵn cho mọi chi nhánh): khách quét mặt hàng, bấm Thanh toán, điện thoại hiện mã QR ngắn (mã điểm và mã giỏ); thu ngân quét mã vào Dsmart POS, Dsmart POS lấy danh sách mặt hàng bằng API, tạo đơn, tính tiền và báo thanh toán về BRG. Không còn bước thu tiền trong BRG, cổng ra và kiểm tra ngẫu nhiên. Nội dung dưới đây mô tả **luồng cũ**, hiện bị khóa và chỉ dùng khi quản trị chuỗi tắt công tắc "Giỏ QR cho Dsmart POS" ở trang Chi nhánh. Xem thêm bài "Kết nối Dsmart POS".

Ở giai đoạn 1, khách **không tự thanh toán trên điện thoại**. Khách chọn cách trả, nhận mã giỏ hàng, đến **quầy Scan & Checkout**, và **thu ngân xác nhận** đã thu. Chỉ sau xác nhận đó khách mới có QR để ra cổng.

## Các bước chung

1. Khách bấm **Thanh toán** trong giỏ, chọn **Tiền mặt tại quầy** hoặc **Chuyển khoản QR**, bấm **Tiếp tục**.
2. Hệ thống kiểm tra lại giá, khuyến mãi, tồn kho với Dsmart POS (khách đồng ý nếu có thay đổi), **khóa giỏ** và sinh:
   - **Mã giỏ hàng** dạng `GH-Q7-10003` (hiện cả dạng QR).
   - **Nội dung chuyển khoản** dạng `SG Q7 10003` (dùng khi trả bằng chuyển khoản).
3. Khách đến quầy, đưa **mã giỏ hàng** cho thu ngân.
4. Thu ngân quét mã (hoặc nhập tay, hoặc chọn trong **hàng đợi**), kiểm tra giỏ, thu tiền, bấm xác nhận.
5. Màn hình khách **tự chuyển** sang **QR biên nhận**. Hệ thống tự xuất hóa đơn điện tử bán lẻ.

## Trả tiền mặt

```seq
title: Thanh toán tiền mặt
actors: Khách | Thu ngân | Hệ thống
Khách -> Thu ngân: Đưa mã giỏ hàng
Thu ngân -> Hệ thống: Quét mã, mở giỏ
Hệ thống --> Thu ngân: Danh sách mặt hàng, tổng cần thu
Khách -> Thu ngân: Đưa tiền mặt
Thu ngân -> Thu ngân: Nhập số khách đưa, xem tiền thừa
Thu ngân -> Khách: Trả tiền thừa
Thu ngân -> Hệ thống: Bấm Đã thu tiền
Hệ thống --> Khách: Hiện QR biên nhận
Hệ thống -> Hệ thống: Ghi người thu, giờ, xuất hóa đơn
```

- Thu ngân nhập **số tiền khách đưa**. Hệ thống tính **tiền thừa**. Không cho xác nhận khi khách đưa chưa đủ.
- Số tiền mặt ghi nhận là **số cần thu** (không phải số khách đưa), và được cộng vào tiền mặt hệ thống của ca.

## Trả chuyển khoản QR

```seq
title: Thanh toán chuyển khoản QR
actors: Khách | Thu ngân | Ngân hàng | Hệ thống
Khách -> Hệ thống: Chọn chuyển khoản
Hệ thống --> Khách: QR có sẵn số tiền và nội dung
Khách -> Ngân hàng: Quét QR bằng app ngân hàng, chuyển
Khách -> Thu ngân: Đưa mã giỏ hàng
Thu ngân -> Hệ thống: Quét mã, mở giỏ
Thu ngân -> Ngân hàng: Xem thông báo tiền vào
Thu ngân -> Thu ngân: Đối chiếu số tiền, nội dung, tiền đã vào
Thu ngân -> Hệ thống: Tick đủ 3 ô, bấm xác nhận
Hệ thống --> Khách: Hiện QR biên nhận
```

QR chuyển khoản do ứng dụng tự tạo, đã điền sẵn **số tài khoản nhận, số tiền và nội dung**. Khách quét bằng app ngân hàng bất kỳ và giữ nguyên số tiền, nội dung.

### Ba điều kiện bắt buộc trước khi xác nhận

Nút xác nhận chỉ bấm được khi thu ngân đã tick cả ba:

1. **Số tiền đúng:** khớp đúng số cần thu hiển thị.
2. **Nội dung đúng mã giao dịch:** nội dung chuyển khoản chứa mã `SG ...` của giỏ này.
3. **Tiền đã vào tài khoản của công ty:** thấy trong app ngân hàng hoặc thông báo của ngân hàng, **không** dựa vào ảnh chụp màn hình trên điện thoại khách.

> **Quan trọng:** Ảnh chụp màn hình chuyển khoản rất dễ làm giả. Chỉ xác nhận khi chính thu ngân thấy tiền đã vào tài khoản công ty.

## Đổi cách thanh toán

- **Khách đổi:** ở màn chờ, chọn **Đổi cách thanh toán**. Giỏ được mở khóa, khách chọn lại. Mã giỏ hàng cũ mất hiệu lực, có mã mới khi khóa lại.
- **Thu ngân đổi:** khi mở giỏ, thu ngân chọn lại Tiền mặt hoặc Chuyển khoản trước khi xác nhận (ví dụ khách định chuyển khoản nhưng đổi sang tiền mặt).

## Khi chuyển khoản có vấn đề

```flow
title: Xử lý khi thu ngân chưa thấy khoản chuyển đúng
direction: down
a[Khách nói đã chuyển khoản]
b{Thu ngân thấy tiền vào tài khoản?}
c{Số tiền và nội dung đúng?}
d([Tick đủ 3 ô, xác nhận])
e[Đợi một lúc, kiểm tra lại, cho khách xem lại QR]
f{Vẫn chưa thấy tiền?}
g[Đề nghị trả tiền mặt hoặc để quản lý xử lý]
h[Xử lý theo từng trường hợp bên dưới]
a --> b
b -- Có --> c
b -- Chưa --> e
c -- Đúng --> d
c -- Sai --> h
e --> f
f -- Đã thấy --> c
f -- Vẫn chưa --> g
```

| Tình huống | Cách xử lý đề xuất | Ghi chú |
|-----------|--------------------|---------|
| Chưa thấy tiền vào | Chờ ngắn, kiểm tra lại. Không xác nhận. Nếu vẫn chưa thấy, khách trả tiền mặt hoặc để quản lý xử lý | Có thể do chậm báo của ngân hàng |
| Chuyển **thiếu** tiền | Không xác nhận. Khách chuyển bù phần thiếu rồi thu ngân kiểm tra tổng, hoặc trả phần còn lại bằng tiền mặt | Cần chốt cách ghi nhận thanh toán gộp (xem Điểm cần chốt) |
| Chuyển **dư** tiền | Hoàn lại phần dư cho khách ngoài hệ thống, báo quản lý ghi nhận | Ứng dụng chưa có chức năng hoàn tiền |
| **Sai nội dung** hoặc quên nội dung | Không tick "nội dung đúng". Báo quản lý đối chiếu (tên người chuyển, số tiền, giờ) rồi quyết định | Cần chốt quy định |
| Chuyển nhầm tài khoản khác | Không xác nhận. Hướng dẫn khách tự liên hệ ngân hàng | Công ty không nhận được tiền |

> **Cần xác nhận:** Các cách xử lý chuyển khoản sai ở trên là đề xuất, chưa có chính sách chính thức. Xem mục "Điểm cần chốt".

## Thu bổ sung

Khi kiểm tra ngẫu nhiên phát hiện khách còn hàng chưa quét, nhân viên ghi **chênh lệch** và chọn **thu bổ sung**. Khoản này:

- Nếu ghi **trước** khi thu tiền (kiểm tra tại quầy): được **cộng vào số cần thu** trong cùng một lần thanh toán.
- Nếu ghi **sau** khi đã thu (kiểm tra ở cổng): thu ngân thu thêm riêng, bằng tiền mặt hoặc chuyển khoản, rồi nhân viên cổng quét lại QR để cho qua.

Xem thêm "Cổng ra và kiểm tra ngẫu nhiên".

## Khi chi nhánh thu tiền qua Dsmart POS

Áp dụng cho chi nhánh được quản trị chuỗi chuyển sang **Qua Dsmart POS**. Thu ngân dùng **Dsmart POS** để thu tiền, không dùng app nhân viên của BRG.

```seq
title: Thanh toán khi thu tiền qua POS
actors: Khách | Thu ngân | POS | Hệ thống BRG
Khách -> Hệ thống BRG: Chọn Thanh toán tại quầy, khóa giỏ
Hệ thống BRG --> Khách: Mã giỏ hàng GH-... (QR)
Khách -> Thu ngân: Đưa mã giỏ hàng
Thu ngân -> POS: Quét mã trong POS
POS -> Hệ thống BRG: Nhận giỏ
Hệ thống BRG --> POS: Danh sách mặt hàng, thông tin hóa đơn khách đã nhập
POS --> Thu ngân: Đơn đã có đủ mặt hàng
Khách -> Thu ngân: Trả tiền trên POS bằng QR, tiền mặt hoặc thẻ
POS -> POS: Xuất hóa đơn điện tử
POS -> Hệ thống BRG: Báo đã thanh toán, số tiền, cách trả
Hệ thống BRG --> Khách: Tự xác nhận
```

**Khách** chỉ có một lựa chọn "Thanh toán tại quầy". Trước khi khóa giỏ khách có thể nhập **email** nhận hóa đơn và, nếu cần, **thông tin hóa đơn công ty** (mã số thuế, tên, địa chỉ), để Dsmart POS xuất đúng hóa đơn ngay từ đầu. (Cách vận hành hiện nay: khách tự khai báo hóa đơn qua link nhà cung cấp sau khi thanh toán.)

**Thu ngân** quét mã giỏ hàng bằng máy quét của Dsmart POS. Dsmart POS nhận mặt hàng từ BRG và tạo đơn, thu ngân không gõ tay. Khi thu xong, Dsmart POS báo về BRG. Không còn bước thu ngân tick hay bấm xác nhận trong BRG, vì **Dsmart POS đã biết tiền thu thật hay chưa**.

**Trạng thái giỏ hàng** mà khách thấy trên điện thoại:
- Chờ thu ngân quét: "Đưa mã này cho thu ngân quét vào máy tính tiền".
- Dsmart POS đã nhận giỏ: "Đơn của bạn đã vào máy tính tiền, thanh toán tại quầy". Từ lúc này khách **không sửa được giỏ**.
- Dsmart POS báo đã thanh toán: tự chuyển sang QR ra cổng (có bảo vệ) hoặc màn hoàn tất (không bảo vệ).

**Số tiền:** Dsmart POS tự tính lại giá và khuyến mãi theo quy tắc của Dsmart POS. Số tiền Dsmart POS báo mới là **số tiền thật** và được ghi nhận. Số trên điện thoại khách lúc khóa giỏ chỉ là tạm tính. Khi hai số khác nhau, giao dịch được đánh dấu **lệch tiền** và hiện ở trang **Đơn Dsmart POS** của web quản trị để quản lý xem lại.

**Hủy đơn do Dsmart POS làm** (Dsmart POS có sẵn chức năng này):
- Hủy **trước khi thanh toán:** giỏ được nhả về cho khách. Khách sửa giỏ rồi khóa lại sẽ có mã giỏ mới.
- Hủy **sau khi thanh toán** (hoàn tiền) khi khách chưa ra cổng: QR ra cổng mất hiệu lực, khoản thu không tính vào doanh thu của BRG, hóa đơn chuyển sang "yêu cầu hủy".
- Hủy khi khách **đã ra:** BRG ghi nhận, loại khỏi doanh thu và để lại dấu vết; việc xử lý hàng đã ra do cửa hàng.

**Khi Dsmart POS gặp sự cố:**
- **Giỏ QR:** khách chưa trả tiền thì chờ khoảng **5 phút** kể từ lần quét gần nhất (trong lúc đó giỏ tạm khóa), bấm **Tiếp tục mua sắm** rồi **Thanh toán** để lấy mã mới. Khách đã trả tiền thì không thu lại; Dsmart POS báo lại sau, BRG vẫn ghi nhận.
- **Luồng nhận giỏ qua API:** Dsmart POS nhận giỏ nhưng **không báo kết quả** (Dsmart POS sập giữa chừng): quản lý mở **Đơn Dsmart POS** và bấm **Nhả giỏ** (bắt buộc ghi lý do) để khách sửa giỏ hoặc khóa lại. Nếu Dsmart POS sau đó vẫn báo đã thanh toán cho đơn đó, BRG từ chối và cần đối soát tay với Dsmart POS.
- Dsmart POS **ngừng hẳn** trong thời gian dài: quản trị chuỗi chuyển chi nhánh về **Tự thu trong BRG** (cần không còn giỏ chờ thu) để thu ngân dùng quy trình thủ công ở trên, rồi chuyển lại khi Dsmart POS sẵn sàng.

> **Quan trọng:** Ở chế độ Dsmart POS không còn người xác nhận trong BRG, nên **đối soát từng giao dịch BRG với Dsmart POS** hằng ngày (trang Đơn Dsmart POS, mục lệch tiền) là bước kiểm soát chính. Xem "Quản lý, đối soát và hủy giao dịch".

> **Đơn bị bỏ quên:** giỏ QR chưa thanh toán tự hết hạn sau 30 phút (chỉnh được ở trang Giỏ hàng: thời gian & giới hạn), giỏ hàng của khách vẫn giữ để lấy mã mới.

## Hóa đơn điện tử

- Khi thu tiền xong, hệ thống **tự xuất hóa đơn bán lẻ** cho giao dịch (không cần khách làm gì).
- Khách có thể **nhập email** để nhận hóa đơn, hoặc **xin hóa đơn công ty** (mã số thuế, tên, địa chỉ, email). Hóa đơn công ty **thay thế** hóa đơn bán lẻ và **chỉ xuất được trong ngày** phát sinh giao dịch.
- Nếu nhà cung cấp hóa đơn lỗi, giao dịch **vẫn hoàn tất**, khách vẫn ra cổng. Hóa đơn ở trạng thái **đang chờ**, hệ thống tự thử lại khoảng 2 phút một lần, quản trị có nút **Thử lại hóa đơn treo**.

> **Lưu ý:** Mô tả trên là cho chế độ **tự thu**. Ở chế độ **Dsmart POS**, hóa đơn điện tử do **Dsmart POS phát hành** và gửi link kèm khi báo thanh toán; BRG chỉ hiện nút **Xem hóa đơn điện tử** và **Xem chi tiết giao dịch** cho khách, không tự xuất hóa đơn và không cần cấu hình link khai báo. Ở chế độ tự thu, hóa đơn điện tử của BRG hiện chạy bản giả lập; khi nối nhà cung cấp thật cần chốt bên nào xuất để không xuất trùng.

## Các trạng thái và nơi xem

| Việc cần xem | Ở đâu |
|--------------|-------|
| Giỏ nào đang chờ thu | App nhân viên, mục Hàng đợi |
| Một giao dịch đã đi qua những bước nào, ai làm | Web quản trị, Giao dịch, chi tiết giao dịch |
| Tiền mặt và chuyển khoản trong ngày | Web quản trị, Hôm nay và Đối soát |
