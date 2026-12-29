---
title: Quản lý, đối soát và hủy giao dịch
summary: Công việc hằng ngày của quản lý chi nhánh, đối soát tiền mặt và chuyển khoản, hủy giao dịch, theo dõi chênh lệch và điều chỉnh tỷ lệ kiểm tra.
group: nghiep-vu
order: 60
access: all
---

# Quản lý, đối soát và hủy giao dịch

> **Luồng hiện hành là "Giỏ QR cho Dsmart POS"** (bật sẵn cho mọi chi nhánh): khách quét mặt hàng, bấm Thanh toán, điện thoại hiện mã QR ngắn (mã điểm và mã giỏ); thu ngân quét mã vào Dsmart POS, Dsmart POS lấy danh sách mặt hàng bằng API, tạo đơn, tính tiền và báo thanh toán về BRG. Không còn bước thu tiền trong BRG, cổng ra và kiểm tra ngẫu nhiên. Nội dung dưới đây mô tả **luồng cũ**, hiện bị khóa và chỉ dùng khi quản trị chuỗi tắt công tắc "Giỏ QR cho Dsmart POS" ở trang Chi nhánh. Xem thêm bài "Kết nối Dsmart POS".

Vì ở giai đoạn 1 **người** xác nhận thu tiền, các bước kiểm soát của quản lý là phần quan trọng nhất để không thất thoát. Web quản trị cung cấp công cụ cho từng việc dưới đây.

## Việc hằng ngày của quản lý chi nhánh

| Thời điểm | Việc | Mục trong web quản trị |
|-----------|------|------------------------|
| Đầu ngày | Kiểm tra dữ liệu sản phẩm đã đồng bộ, không có cảnh báo Dsmart POS chậm | Hôm nay, Tổng quan |
| Đầu ngày | Ca có đủ **thu ngân** và **cổng ra**, không có cảnh báo thiếu người | Nhân viên và ca |
| Trong ngày | Theo dõi số giỏ chờ thu, ca bị giữ, giao dịch có chênh lệch | Hôm nay |
| Trong ngày | Xử lý các ca **chờ quản lý** | Hôm nay, Giao dịch |
| Cuối ngày | **Đối soát tiền mặt** từng ca | Đối soát |
| Cuối ngày | **Đối soát chuyển khoản** với sao kê ngân hàng | Đối soát |
| Cuối ngày | Xử lý **mã vạch không tìm thấy** | Mã không tìm thấy |
| Hằng tuần | Xem báo cáo, điều chỉnh tỷ lệ kiểm tra | Báo cáo, Kiểm tra ngẫu nhiên |

## Xem toàn chuỗi hay từng chi nhánh

Quản trị chuỗi có ô **Chi nhánh đang xem** ở đầu các trang Hôm nay, Giao dịch, Đơn Dsmart POS, Nhân viên và ca, Kiểm tra ngẫu nhiên, Đối soát và Mã không tìm thấy. Lần đầu mở, ô này để sẵn **Toàn chuỗi**; sau đó trang nhớ lựa chọn gần nhất.

- **Toàn chuỗi** để xem: số liệu được cộng cả chuỗi, danh sách có tên chi nhánh. Bấm vào một dòng chi nhánh trong bảng tổng hợp để xem riêng chi nhánh đó.
- **Phân ca, đổi tỷ lệ kiểm tra và tải sao kê** phải chọn đúng một chi nhánh, để không sửa nhầm cả chuỗi.
- Quản trị chi nhánh chỉ thấy chi nhánh của mình nên không có ô này.

## Đối soát cuối ngày

```flow
title: Đối soát cuối ngày
direction: down
a[Mở mục Đối soát, chọn ngày]
b[Xem từng ca: tiền hệ thống, tiền đếm thực tế, chênh lệch]
c{Ca nào lệch?}
d[Hỏi nhân viên, xem ghi chú lý do, mở giao dịch liên quan]
e[Tải sao kê ngân hàng trong ngày, dán hoặc chọn file CSV]
f[Hệ thống khớp theo mã giao dịch và số tiền]
g{Có dòng không khớp?}
h[Tra giao dịch chỉ có ở hệ thống hoặc chỉ có ở sao kê]
i([Ghi nhận kết quả, xử lý chênh lệch])
a --> b
b --> c
c -- Có --> d
c -- Không --> e
d --> e
e --> f
f --> g
g -- Có --> h
g -- Không --> i
h --> i
```

### Đối soát tiền mặt

- Mỗi ca hiện: nhân viên, giờ bắt đầu và kết thúc, **tiền mặt hệ thống**, **tiền mặt đếm thực tế**, **chênh lệch**, ghi chú.
- Ca **đang mở** hiện tiền hệ thống tính đến thời điểm hiện tại, chưa có số đếm.
- Ca lệch phải có lý do nhân viên ghi khi kết thúc ca. Quản lý xác minh lý do, và nếu cần mở giao dịch để xem lại.

### Đối soát chuyển khoản

1. Lấy **sao kê ngân hàng** của tài khoản nhận tiền trong ngày (dạng bảng có cột **số tiền** và **nội dung**).
2. Dán nội dung CSV hoặc chọn file CSV ở mục Đối soát, tab **Chuyển khoản**. Hệ thống chấp nhận dấu phẩy hoặc chấm phẩy, số có dấu chấm ngăn cách hàng nghìn, và tự bỏ dòng tiêu đề.
3. Hệ thống khớp từng khoản chuyển khoản **đã xác nhận trong ngày** với dòng sao kê theo **mã giao dịch trong nội dung** và **số tiền**.
4. Xử lý kết quả:
   - **Chỉ có ở hệ thống:** thu ngân đã xác nhận nhưng sao kê không có khoản đó. **Nghi vấn nghiêm trọng**, cần xác minh ngay (có thể xác nhận nhầm hoặc khai gian).
   - **Chỉ có ở sao kê:** có tiền vào nhưng không có giao dịch tương ứng (khách chuyển nhưng chưa mua, chuyển dư, hoặc chuyển rồi hủy giỏ). Cần hoàn tiền hoặc đối chiếu.

> **Quan trọng:** Đối soát chuyển khoản hằng ngày là lớp bảo vệ chính chống xác nhận sai. Đừng bỏ qua.

## Hủy giao dịch đã thu

Dùng khi thu ngân bấm nhầm xác nhận, hoặc khách rút lại giỏ sau khi đã trả mà chưa ra cổng.

**Điều kiện:** giao dịch **đã thu tiền** và khách **chưa ra cổng**. Chỉ **quản lý chi nhánh hoặc quản trị chuỗi** thực hiện, và **bắt buộc ghi lý do**.

**Thực hiện:** web quản trị, Giao dịch, mở giao dịch, **Hủy giao dịch**.

**Hệ quả:**
- QR biên nhận **mất hiệu lực** ngay (quét ở cổng báo không hợp lệ).
- Các khoản thu của giao dịch bị đánh dấu hủy, **không còn tính** vào doanh thu và tiền mặt hệ thống của ca.
- Hóa đơn đã xuất chuyển sang trạng thái **yêu cầu hủy**, cần xử lý với nhà cung cấp hóa đơn.
- Mọi thao tác được ghi nhật ký.

> **Cần xác nhận:** Ứng dụng chưa có chức năng **hoàn tiền**. Hoàn tiền cho khách (tiền mặt hoặc chuyển khoản lại) làm ngoài hệ thống, quản lý ghi nhận bằng ghi chú hủy. Khi khách đã ra cổng thì không hủy được. Xem "Điểm cần chốt".

## Đơn Dsmart POS và đối soát với Dsmart POS

Ở chi nhánh **thu tiền qua Dsmart POS**, trang **Đơn Dsmart POS** (web quản trị) liệt kê mọi giỏ Dsmart POS đã nhận: mã giỏ, mã đơn Dsmart POS, trạng thái (đã nhận, đã thanh toán, đã hủy), **tổng BRG so với số tiền Dsmart POS**, số hóa đơn, thu ngân và quầy. Trang tự làm mới.

Việc quản lý cần làm:

| Việc | Cách làm |
|------|----------|
| **Đơn lệch tiền** (số Dsmart POS khác tạm tính của BRG) | Xem nguyên nhân: khuyến mãi theo hóa đơn, làm tròn, hay sai sót. Lệch lớn hoặc lặp lại thì báo bộ phận Dsmart POS |
| **Đơn chờ lâu** (Dsmart POS đã nhận giỏ nhưng quá 10 phút chưa báo thanh toán) | Hỏi thu ngân. Nếu Dsmart POS sập giữa chừng, bấm **Nhả giỏ** kèm lý do để khách không bị kẹt. Nhả rồi mà Dsmart POS vẫn báo đã thanh toán: giỏ QR thì BRG vẫn ghi nhận và đánh dấu để đối soát, luồng nhận giỏ qua API thì BRG từ chối, phải đối soát tay. **Giỏ QR thường không có trạng thái này** vì Dsmart POS chỉ báo khi đã thu tiền; khách tự bấm "Tiếp tục mua sắm" để lấy lại giỏ |
| **Báo thanh toán bị từ chối** (tab Cần xử lý) | Dsmart POS báo đã thu nhưng BRG không ghi nhận được (sai dữ liệu, sai mã điểm, hai máy cùng thu một giỏ, khóa API đã hết hạn). Đối chiếu với Dsmart POS, nhờ báo lại nếu cần. Báo lại thành công thì dòng này tự mất. Không lưu được lần gọi dùng khóa API chưa từng có trong hệ thống hoặc nội dung không đọc được |
| **Có thể thu hai lần** (tab Cần xử lý) | Hai mã giỏ của cùng một lần mua đều đã thu và có mặt hàng trùng. Kiểm tra trên Dsmart POS, hoàn tiền cho khách nếu thu trùng |
| **Thu thấp bất thường** (tab Cần xử lý) | Thu thấp hơn tạm tính từ 30% và từ 50.000đ trở lên. Hỏi thu ngân: khách bớt hàng, khuyến mại lớn, hay gõ nhầm |
| **Đã quét ở quầy, chưa báo thanh toán** (tab Cần xử lý) | Quá 10 phút từ lúc thu ngân quét. Kiểm tra trên Dsmart POS: đã thu mà chưa báo sang, hay khách bỏ lại hàng |
| **Đơn đã hủy sau khi khách ra** | Xem nhật ký và xác minh với Dsmart POS, xử lý hàng hóa theo quy định của cửa hàng |
| **Đối soát cuối ngày** | So số giao dịch và số tiền BRG đã thu trong ngày với báo cáo bán hàng của Dsmart POS (đơn có nguồn Scan & Checkout). Chênh lệch phải giải thích được |

Tiền mặt và chuyển khoản ở chế độ Dsmart POS **do Dsmart POS đối soát** (két theo ca của Dsmart POS, sao kê theo Dsmart POS). Các màn đối soát tiền mặt và sao kê trong BRG chỉ còn ý nghĩa cho chi nhánh tự thu, nên trang Đối soát ẩn chúng ở chi nhánh dùng giỏ QR (trừ khi ngày đang xem còn số liệu cũ).

**Có hàng thêm ở quầy** (trang Hôm nay, Báo cáo, Tổng quan) chỉ biết được khi Dsmart POS gửi danh sách hàng lúc báo thanh toán. Ví dụ `2/15 đơn`: 15 đơn có danh sách hàng, trong đó 2 đơn có hàng thêm. "Chưa có số liệu" nghĩa là chưa đơn nào có danh sách hàng, không phải là không có hàng thêm.

## Truy vết một giao dịch

Mở **Giao dịch**, tìm theo mã giỏ (`GH-...`) hoặc mã giao dịch (`SG-...`). Trang chi tiết có **dòng thời gian**: khách bắt đầu, số lần quét, khóa giỏ, ai thu tiền và bằng cách nào (kể cả tiền khách đưa, tiền thừa), hóa đơn, quét ở cổng nào, kết quả kiểm tra, quyết định của quản lý. Dùng khi khách khiếu nại hoặc tiền lệch.

## Theo dõi và điều chỉnh tỷ lệ kiểm tra

- Mục **Kiểm tra ngẫu nhiên** hiện số liệu 7 ngày: số lượt kiểm tra, số lần phát hiện chênh lệch, tỷ lệ.
- Báo cáo hiện **tỷ lệ chênh lệch** theo ngày.
- Gợi ý vận hành: bắt đầu tỷ lệ cao khi thí điểm. Giảm dần khi tỷ lệ chênh lệch ổn định ở mức thấp và đủ dữ liệu (nên có ít nhất vài tuần). Tăng lại khi thấy chênh lệch tăng hoặc có sự cố.

> **Cần xác nhận:** Chưa có ngưỡng chính thức để quyết định tăng hoặc giảm tỷ lệ. Xem "Điểm cần chốt".

## Mã vạch không tìm thấy

Mỗi lần khách quét một mã **không có trong dữ liệu Dsmart POS** của chi nhánh, mã được ghi vào danh sách này (kèm số lần quét và lần cuối). Quản lý chuyển cho bộ phận hàng hóa bổ sung vào Dsmart POS, rồi đổi trạng thái: **Mới** → **Đã báo Dsmart POS** → **Đã xử lý**. Danh sách cũng giúp phát hiện hàng thiếu dữ liệu.

## Báo cáo

Bill và doanh thu tính vào **ngày thu ngân quét mã giỏ**. Dsmart POS báo thanh toán muộn sang hôm sau (mất mạng) thì vẫn cộng vào ngày quét, nên số của ngày cũ có thể tăng thêm.

Báo cáo theo ngày: số giao dịch, doanh thu, tiền mặt, chuyển khoản, lượt kiểm tra, chênh lệch. Xuất được **CSV** để mở bằng Excel. Quản trị chuỗi xem toàn chuỗi hoặc lọc từng chi nhánh; quản lý chi nhánh chỉ thấy chi nhánh mình.

> **Lưu ý:** Doanh thu trên BRG là **số tham khảo**: tính theo số tiền Dsmart POS báo lúc thanh toán, chưa trừ hàng khách trả lại sau đó. Số chính thức lấy từ Dsmart POS. Báo cáo lấy từ dữ liệu của BRG Scan & Checkout. Doanh thu bán ở quầy thường nằm trong Dsmart POS và chưa được gộp.

## Đánh giá khách hàng

Ngay sau khi thanh toán thành công (chi nhánh có bảo vệ cổng ra: sau khi khách ra cổng), app hỏi khách có hài lòng với cách phục vụ của siêu thị không. Khách chọn **Hài lòng** hoặc **Chưa hài lòng** (có ô ghi nhận xét), có thể chọn thêm nhóm tuổi. Mỗi đơn hỏi một lần, khách bấm **Bỏ qua** được.

Trang **Đánh giá khách hàng** cho xem tỷ lệ hài lòng theo chi nhánh và nhóm tuổi, danh sách nhận xét kèm nút **Xem đơn**, và xuất file mở bằng Excel. Quản trị chi nhánh chỉ thấy chi nhánh của mình.

> **Lưu ý:** Ngày trong bộ lọc là ngày ghi nhận bill. Nhận xét có thể chứa thông tin cá nhân nên bị xóa theo thời hạn giữ thông tin cá nhân của khách; số lượt hài lòng và chưa hài lòng vẫn giữ.
