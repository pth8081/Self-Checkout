# Tài liệu tích hợp Dsmart POS: mã QR giỏ hàng và báo thanh toán

Tài liệu này gửi cho đơn vị làm phần mềm Dsmart POS. Có ba việc Dsmart POS cần làm:

1. **Quét mã QR** trên điện thoại khách để lấy **mã điểm** và **mã giỏ** (mục 2).
2. **Gọi API lấy danh sách mặt hàng** theo mã giỏ (mã vạch, số lượng), rồi tạo đơn hàng và tính tiền (mục 2 và 3).
3. **Gọi API báo thanh toán thành công** về BRG Scan & Checkout (mục 4 và 5). BRG Scan & Checkout trả lại kết quả cho khách và lưu bill.

## Tóm tắt: Dsmart POS cần gọi những API nào

Có **hai API bắt buộc**: (1) **lấy thông tin hàng hóa** sau khi quét mã QR, (2) **cập nhật thanh toán thành công** sau khi thu tiền. Dsmart POS **chỉ dùng hai API này**; các lệnh khác BRG hỗ trợ sẵn nhưng Dsmart POS không dùng. Tài liệu API riêng, gọn, cho lập trình viên Dsmart: `brg-api-dsmart-pos.docx`.

| Việc Dsmart POS làm | API | Bắt buộc | Mục |
|---------------------|-----|----------|-----|
| Quét mã QR, đọc mã điểm và mã giỏ, kiểm tra mã điểm | Không gọi API | Bắt buộc | 2 |
| **Lấy thông tin hàng hóa** (mã vạch, số lượng) | `GET /api/pos/v1/baskets/{mã giỏ}?pointCode=...` | **Bắt buộc** | 2 |
| Tạo đơn, tính giá và khuyến mãi, thu tiền, phát hành hóa đơn điện tử | Không gọi API (việc trên Dsmart POS) | Bắt buộc | 1 |
| **Cập nhật thanh toán thành công** (kèm bill, link hóa đơn, link giao dịch) | `POST /api/pos/v1/baskets/{mã giỏ}/paid` | **Bắt buộc** | 4 |
| Báo đơn đang tính ở quầy thay đổi | `POST .../update` | Không dùng (phụ lục) | 6.1b |
| Gửi bổ sung link hóa đơn điện tử, link giao dịch | `POST .../invoice` | Không dùng (phụ lục) | 4 |
| Hủy đơn (khách đổi ý, chưa thu tiền) | `POST .../cancelled` | Không dùng (phụ lục) | 6.2 |
| Hoàn trả một phần sau khi đã thanh toán | `POST .../refund` | Không dùng (phụ lục) | 6.3 |

> Từ phiên bản 6.1 Dsmart POS chỉ dùng hai lệnh đầu (lấy giỏ và báo thanh toán). Bốn lệnh còn lại BRG vẫn hỗ trợ sẵn, xem mục "Phạm vi tích hợp với Dsmart POS" ở cuối tài liệu.

## Hóa đơn điện tử và link giao dịch: do Dsmart POS gửi kèm

**Dsmart POS phát hành hóa đơn điện tử và gửi link về cho BRG Scan & Checkout.** Khi báo thanh toán, Dsmart POS gửi kèm hai link (không bắt buộc, nên có):

- `invoiceUrl`: link **hóa đơn điện tử** của khách.
- `transactionUrl`: link **chi tiết giao dịch** của khách trên hệ thống Dsmart POS.

BRG Scan & Checkout hiện cho khách hai nút **Xem hóa đơn điện tử** và **Xem chi tiết giao dịch** ở màn hình sau thanh toán, trên bill, trong email và trong bill PDF. BRG Scan & Checkout **không phát hành hóa đơn** và **không cần cấu hình link khai báo hóa đơn** nữa; khách không phải tự khai báo ở trang của nhà cung cấp.

Nếu hóa đơn điện tử phát hành **chậm hơn** lúc thu tiền, Dsmart POS báo thanh toán trước (không kèm link), rồi (nếu hai bên thống nhất dùng, hiện Dsmart POS không dùng) gửi link bổ sung bằng lệnh `POST /api/pos/v1/baskets/{mã giỏ}/invoice` (mục 4). Link phải bắt đầu bằng `https://`.

## 1. Quy trình tổng thể

```mermaid
sequenceDiagram
    participant K as Khách (điện thoại)
    participant B as BRG Scan & Checkout
    participant P as Phần mềm POS
    K->>K: Quét mã vạch từng mặt hàng, thấy tạm tính
    K->>K: Bấm Thanh toán, điện thoại hiện mã QR
    K->>P: Thu ngân quét mã QR ngắn (chỉ mã điểm và mã giỏ)
    P->>B: GET /api/pos/v1/baskets/{mã giỏ}?pointCode=... (lấy danh sách mặt hàng)
    B-->>P: Mã vạch và số lượng từng mặt hàng
    P->>P: Tạo đơn, tính giá và khuyến mãi, thu tiền
    P->>B: POST /api/pos/v1/baskets/{mã giỏ}/paid (mã đơn POS, số tiền, bill)
    B-->>P: 200 OK (kể cả khi gửi trùng)
    B-->>K: Màn hình khách: "Đã hoàn thành thanh toán", xem bill, tải PDF
```

| Bước | Ai làm | Nội dung |
|------|--------|----------|
| 1 | Khách và BRG Scan & Checkout | Khách quét mặt hàng bằng điện thoại. Điện thoại hiện **tạm tính**, chỉ để tham khảo |
| 2 | BRG Scan & Checkout | Khi khách bấm Thanh toán, điện thoại gửi giỏ lên máy chủ rồi hiện mã QR **ngắn**, chỉ chứa **mã điểm và mã giỏ** |
| 3 | Dsmart POS | Thu ngân quét mã QR. Dsmart POS đọc mã điểm, mã giỏ, kiểm tra mã điểm, rồi **gọi API lấy danh sách mặt hàng** (mã vạch, số lượng) và **tạo đơn** |
| 4 | Dsmart POS | Tính giá và khuyến mãi **theo hệ thống của Dsmart POS**, thu tiền (tiền mặt, QR, thẻ), phát hành hóa đơn điện tử |
| 5 | Dsmart POS | **Báo thanh toán về BRG Scan & Checkout** bằng API ở mục 4. Số tiền trong báo cáo này là số tiền thật |
| 6 | BRG Scan & Checkout | Ghi nhận, màn hình khách hiện hoàn thành, khách xem và tải bill |

**Hai mã định danh cần phân biệt**

| Tên | Do ai sinh | Có trong mã QR | Dùng để |
|-----|-----------|----------------|---------|
| **Mã giỏ** (ví dụ `Q7-LM3K2AB`) | BRG Scan & Checkout (điện thoại khách) | Có | Dsmart POS dùng mã giỏ để lấy danh sách mặt hàng, và gửi lại trong đường dẫn khi báo thanh toán |
| **Mã đơn Dsmart POS** (`posOrderRef`, mã giao dịch hoặc mã bill của Dsmart POS) | Dsmart POS | Không | Dsmart POS gửi lại trong báo thanh toán. BRG Scan & Checkout dùng để **chống ghi trùng** và đối soát |

## Quy tắc then chốt: kiểm tra mã điểm

> **Dsmart POS bắt buộc kiểm tra mã điểm trước mọi bước khác.** Mã điểm trong mã QR phải **đúng bằng mã điểm của cửa hàng mà máy Dsmart POS đang bán**. Không khớp thì **từ chối ngay: không tạo đơn, không thu tiền**, báo thu ngân "Mã này của cửa hàng khác". Không có ngoại lệ.

Mã điểm đi từ đâu đến đâu:

1. Quản trị BRG Scan & Checkout nhập **mã điểm** cho từng chi nhánh (đúng mã của cửa hàng trong hệ thống giá và Dsmart POS).
2. Khách quét mã QR dán ở cổng vào của cửa hàng. BRG Scan & Checkout biết khách ở chi nhánh nào và lấy mã điểm của chi nhánh đó.
3. Giá của từng mặt hàng được tra theo mã điểm này, và mã điểm được ghi vào mã QR giỏ hàng.
4. Dsmart POS quét mã QR giỏ, **so mã điểm trong mã QR với mã điểm của mình**. Khác thì từ chối.
5. Khi gọi API lấy danh sách mặt hàng và khi báo thanh toán, Dsmart POS phải gửi `pointCode` (mã điểm của mình). Với lệnh lấy hàng, khác mã điểm thì BRG Scan & Checkout **không trả hàng** (lỗi `POINT_MISMATCH`). Với lệnh báo thanh toán, Dsmart POS phải gửi lại `pointCode` (mã điểm của mình). BRG Scan & Checkout so với mã điểm của giỏ; **khác thì từ chối** (lỗi `POINT_MISMATCH`), không ghi thanh toán.

Cửa hàng **chưa có mã điểm** thì không bật được và khách không tạo được mã QR giỏ.

## 2. Định dạng mã QR và lấy danh sách mặt hàng

Mã QR **chuẩn** rất ngắn, chỉ chứa mã điểm và mã giỏ. Danh sách mặt hàng (mã vạch, số lượng) **không nằm trong mã QR** mà Dsmart POS lấy bằng API ngay sau khi quét, nên mã QR luôn nhỏ, quét nhanh dù giỏ có nhiều mặt hàng.

Một chuỗi văn bản ASCII, các phần ngăn bằng ký tự `|`:

```
BRG2|<mã điểm>|<mã giỏ>|<giờ>|<CRC16>
```

Ví dụ (có sẵn trong `docs/mau/qr-gio-hang-mau.txt` và ảnh `docs/mau/qr-gio-hang-mau.svg`):

```
BRG2|SP-0107|Q7-LM3K2AB|1793845800|28C3
```

| Phần | Ý nghĩa |
|------|---------|
| `BRG2` | Nhận dạng và phiên bản (mã chuẩn, ngắn) |
| mã điểm | Mã siêu thị trong hệ thống giá và Dsmart POS, do quản trị BRG Scan & Checkout nhập cho từng chi nhánh. Dsmart POS **bắt buộc so với điểm bán của máy đang dùng**, khác thì từ chối |
| mã giỏ | Duy nhất. Dsmart POS dùng để lấy danh sách mặt hàng và **lưu mã này** để không tạo đơn hai lần nếu mã bị quét lại |
| giờ | Giờ tạo giỏ, giây Unix |
| CRC16 | CRC16-CCITT (đa thức `0x1021`, khởi tạo `0xFFFF`), 4 ký tự hex viết hoa, tính trên toàn bộ chuỗi đứng **trước dấu `|` cuối cùng** |

### Lấy danh sách mặt hàng: API

`GET https://scan.hcrc.vn/api/pos/v1/baskets/{mã giỏ}?pointCode={mã điểm}`

Gọi ngay sau khi quét và kiểm tra mã điểm. `pointCode` là mã điểm **đọc từ mã QR**, bắt buộc. Cùng header `X-Api-Key` như mọi lệnh khác:

```bash
curl -H "X-Api-Key: brgpos_xxxxxxxx" \
  "https://scan.hcrc.vn/api/pos/v1/baskets/Q7-LM3K2AB?pointCode=SP-0107"
```

Kết quả:

```json
{
  "code": "Q7-LM3K2AB",
  "pointCode": "SP-0107",
  "status": "awaiting_counter",
  "createdAt": "2026-11-05T08:30:00.000Z",
  "itemCount": 3,
  "total": 70500,
  "items": [
    { "idx": 1, "sku": "SUA01", "barcode": "8936036123456", "name": "Sữa tươi 1L", "qty": 2, "unitPrice": 29000, "priced": true },
    { "idx": 2, "sku": "MI01", "barcode": "8934567890123", "name": "Mì ly hải sản", "qty": 1, "unitPrice": 12500, "priced": true }
  ],
  "posOrderRef": null
}
```

- `items`: dựng đơn từ `sku` (SKU_ID) và `qty` (xem "Cấu trúc dữ liệu giỏ hàng" ngay dưới). Mặt hàng mà hệ thống giá chưa có giá thì `name` và `unitPrice` là `null`: Dsmart POS tự tra tên và tính giá theo mã vạch. `name` và `unitPrice` chỉ để hiển thị tham khảo, **Dsmart POS tự tính giá** theo hệ thống của mình. `total` là tạm tính của BRG Scan & Checkout, chỉ để đối chiếu, **không dùng làm số tiền thu**.
- `status`: chỉ khi là `awaiting_counter` mới tạo đơn. `cancelled` (kèm `reason: "expired"` nếu mã quá hạn, mục 6.6) hoặc `paid` thì báo thu ngân và **không tạo đơn**.
- Lỗi: `409 POINT_MISMATCH` (mã điểm khác cửa hàng của giỏ, **không trả hàng**), `400 POINT_REQUIRED` (thiếu `pointCode`).
- **`404 BASKET_NOT_FOUND`**: máy chủ không có giỏ với mã này, hoặc giỏ thuộc chi nhánh mà khóa API không dùng cho (không lộ mã giỏ có thật). Điện thoại chỉ hiện mã QR **sau khi máy chủ đã nhận giỏ**, nên với mã đọc đúng thì không gặp lỗi này. Nếu gặp, thu ngân quét lại; vẫn không được thì báo "Mã không hợp lệ, nhờ khách bấm Thanh toán lại".
- Có thể gọi lại nhiều lần an toàn, lệnh này **không thay đổi nội dung giỏ**.

### Cấu trúc dữ liệu giỏ hàng

**Mã giỏ** (`code`): chuỗi `<mã chi nhánh>-<8 ký tự>`, ví dụ `Q7-LM3K2AB`. Mã chi nhánh là mã của BRG Scan & Checkout (1 đến 6 ký tự chữ hoa hoặc số, **không phải mã điểm**). Tám ký tự sau gồm 5 ký tự thời gian (hệ cơ số 36) và 3 ký tự ngẫu nhiên (bỏ `I`, `O`, `0`, `1`). Quy tắc kiểm tra: `^[A-Z0-9]{1,6}-[A-Z0-9]{6,12}$`, tối đa 19 ký tự, không phân biệt hoa thường khi so khớp. Dsmart POS coi đây là **chuỗi bất kỳ** (không tách ra để suy ra ý nghĩa), chỉ lưu và gửi lại nguyên văn.

**Nội dung giỏ** (`items`): mỗi dòng ứng với ba thông tin `[IDX, SKU_ID, QTY]`:

| Trường | Ý nghĩa |
|--------|---------|
| `idx` | Số thứ tự dòng trong giỏ, bắt đầu từ 1 |
| `sku` | **SKU_ID**: mã hàng nội bộ (cùng mã với `maHang` của API giá). `null` với mặt hàng "chưa có giá" |
| `qty` | Số lượng, **số nguyên từ 1 đến 99** mỗi dòng. Cùng mặt hàng đã gộp thành một dòng. Với hàng cân ký, `qty` là số túi khách quét, **không phải số kg** |
| `barcode` | Mã vạch khách đã quét (phụ, để đối chiếu và tra khi `sku` là `null`) |
| `name`, `unitPrice`, `priced` | Tên, đơn giá BRG và cờ có giá (chỉ để hiển thị; Dsmart POS tự tính giá) |

Các loại mặt hàng có thể gặp trong `items`:

1. **Hàng thường có giá** (`priced: true`): `unitPrice` là giá đang áp dụng, đã là giá khuyến mãi nếu API giá báo có khuyến mãi.
2. **Hàng "chưa có giá"** (`priced: false`): API giá hết thời gian hoặc chưa có giá. `sku`, `name`, `unitPrice` là `null`, Dsmart POS tra theo `barcode` và gửi lại `barcode` đó trong `lines` khi báo thanh toán.
3. **Hàng ngừng bán** vẫn có thể nằm trong giỏ nếu mới ngừng sau khi khách quét; Dsmart POS tự quyết định bán hay không.

4. **Hàng cân ký** (đơn vị tính là kg trong hệ thống giá): cấu trúc như hàng thường, `unitPrice` là giá **1 kg**, `qty` là số túi. `total` của giỏ **không gồm** hàng cân. Thu ngân cân lại, Dsmart POS tính tiền theo số kg và gửi số kg đó ở `qty` trong `lines` (nhận số lẻ, ví dụ `0.75`).

Không có loại nào khác: không có combo hay hàng có số lượng lẻ.

**Nội dung Dsmart POS gửi lại** khi thanh toán (`/paid`): bắt buộc `pointCode`, `posOrderRef`, `amount` (số tiền thực thu), `method`; nên có `invoiceUrl`, `transactionUrl`; có thể kèm `invoiceNo`, `cashier`, `terminal`, `paidAt`, `note`. `lines` (các dòng bill) **không bắt buộc** và chỉ cần `sku` và `qty`, riêng mặt hàng có `sku` là `null` thì gửi `barcode` (Dsmart POS không phải gửi giá bán thực). BRG tạm tính giá từng dòng theo giá BRG đã biết; chênh lệch so với `amount` hiện là dòng "Điều chỉnh theo hóa đơn" trên bill của khách.

**Nội dung báo thay đổi ở quầy** (`/update`), chỉ phần chênh so với giỏ khách quét, không có giá:

```json
{ "pointCode": "SP-0107", "posOrderRef": "POS-20261105-000123",
  "changes": [
    { "sku": "SUA01", "qty": 1, "op": "remove" },
    { "sku": "MI01",  "qty": 2, "op": "add" } ] }
```

`op` là `add` (thêm) hoặc `remove` (bớt); `qty` là số nguyên dương. Mặt hàng chưa có trong giỏ mà `add` thì được thêm vào. Dạng `lines` (toàn bộ đơn) vẫn dùng được.

### Điện thoại khách cần có mạng để hiện mã QR

Điện thoại **gửi giỏ lên máy chủ trước, rồi mới hiện mã QR**. Khách mất mạng lúc bấm Thanh toán thì điện thoại báo "Cần có mạng để tạo mã QR thanh toán" và chưa hiện mã; có mạng lại mã tự hiện. Mã đã hiện được lưu trên điện thoại. Vì danh sách mặt hàng nằm trên máy chủ, Dsmart POS lấy hàng bằng API mà không phụ thuộc mạng của điện thoại khách.

Máy quét nên là loại đọc được mã 2D (không phải máy laser đọc vạch).

### Tính CRC16 (ví dụ)

```python
def crc16(s: str) -> str:
    crc = 0xFFFF
    for ch in s.encode("ascii"):
        crc ^= ch << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return f"{crc:04X}"

text = "BRG2|SP-0107|Q7-LM3K2AB|1793845800|28C3"
body, _, check = text.rpartition("|")
assert crc16(body) == check   # đúng thì mã chưa bị sửa hoặc đọc sai
```

```csharp
static string Crc16(string s) {
    ushort crc = 0xFFFF;
    foreach (byte b in System.Text.Encoding.ASCII.GetBytes(s)) {
        crc ^= (ushort)(b << 8);
        for (int i = 0; i < 8; i++) crc = (crc & 0x8000) != 0 ? (ushort)((crc << 1) ^ 0x1021) : (ushort)(crc << 1);
    }
    return crc.ToString("X4");
}
```

### Dsmart POS xử lý khi quét

1. Kiểm tra tiền tố `BRG2|` và CRC16. Sai thì báo "Mã không hợp lệ, nhờ khách tạo lại".
2. **Kiểm tra mã điểm (bắt buộc):** phải bằng mã điểm của cửa hàng máy Dsmart POS đang bán. Không khớp thì **từ chối, không tạo đơn, không thanh toán**, báo thu ngân "Mã này của cửa hàng khác".
3. Kiểm tra mã giỏ chưa dùng. Đã dùng thì mở lại đơn cũ, không tạo đơn mới.
4. Gọi `GET /api/pos/v1/baskets/{mã giỏ}?pointCode=...` để lấy danh sách mặt hàng (mục 2). Chỉ tạo đơn khi `status` là `awaiting_counter`.
5. Với mỗi dòng, tìm sản phẩm theo mã vạch (mã nhà cung cấp hoặc mã nội bộ đều được, tùy Dsmart POS) và thêm đúng số lượng. Mã không có trong Dsmart POS thì báo thu ngân xử lý tại chỗ.
6. Dsmart POS tự tính giá, khuyến mãi, trừ kho. **BRG Scan & Checkout không quản lý tồn kho và không tính tiền thay Dsmart POS.**

## 3. Thông tin BRG Scan & Checkout cung cấp cho Dsmart POS để chạy được

| Thông tin | Cách có |
|-----------|---------|
| Địa chỉ API (ví dụ `https://scan.hcrc.vn`) | BRG Scan & Checkout cung cấp |
| Khóa API | Quản trị BRG Scan & Checkout tạo ở mục Tích hợp, có thể giới hạn theo chi nhánh. Chỉ hiện **một lần** |
| Mã điểm của từng chi nhánh | Quản trị BRG Scan & Checkout nhập, hai bên thống nhất với mã điểm trong Dsmart POS |
| Môi trường thử và mã QR mẫu | BRG Scan & Checkout cấp môi trường thử, kèm mã QR mẫu ở `docs/mau/` |

## 4. API báo thanh toán thành công

Xác thực: mọi lệnh gọi đều gửi khóa API trong header `X-Api-Key: <khóa API>`. Chỉ gọi qua HTTPS. Nội dung JSON, UTF-8.

`POST /api/pos/v1/baskets/{mã giỏ}/paid`

```json
{
  "pointCode": "SP-0107",
  "posOrderRef": "POS-20261105-000123",
  "amount": 60800,
  "method": "qr_transfer",
  "cashier": "Lan",
  "terminal": "QUAY-02",
  "lines": [
    { "barcode": "8936036123456", "name": "Sữa tươi 1L", "qty": 2, "unitPrice": 29000, "discount": 0, "lineTotal": 58000 },
    { "barcode": "8934567890123", "name": "Mì ăn liền tôm", "qty": 1, "unitPrice": 4800, "discount": 2000, "lineTotal": 2800 }
  ]
}
```

| Trường | Bắt buộc | Ý nghĩa |
|--------|----------|---------|
| `pointCode` | **Có** | **Mã điểm của cửa hàng máy Dsmart POS đang bán.** BRG Scan & Checkout so với mã điểm của giỏ, khác thì từ chối. |
| `posOrderRef` | **Có** | Mã đơn (mã giao dịch hoặc mã bill) trên Dsmart POS. **Khóa chống trùng** |
| `amount` | **Có** | Số tiền thực thu, VND, số nguyên dương |
| `method` | **Có** | `cash`, `qr_transfer`, `card`, `ewallet` |
| `lines` | Nên có | Các dòng bill Dsmart POS với giá và khuyến mãi thật. Có thì khách thấy đúng bill Dsmart POS. Không có thì khách thấy bản tạm tính, ghi rõ "chưa có bill chính thức" |
| `cashier`, `terminal` | Không | Hiện trên bill và báo cáo |
| `invoiceUrl` | Không, nên có | Link **hóa đơn điện tử** của khách (https). Hiện thành nút "Xem hóa đơn điện tử" cho khách |
| `transactionUrl` | Không, nên có | Link **chi tiết giao dịch** của khách (https). Hiện thành nút "Xem chi tiết giao dịch" |

Mỗi dòng của `lines`:
- **Bắt buộc:** `sku` (SKU_ID) hoặc `barcode`, và `qty` (số lượng).
- **Mặt hàng "chưa có giá"** (`sku` trong giỏ là `null`): **bắt buộc gửi lại đúng `barcode`** đã nhận từ giỏ (có thể kèm `sku`), nên gửi `name` và `lineTotal`. Nếu chỉ gửi `sku`, BRG không ghép được với giỏ và bill của khách báo nhầm là đơn khác giỏ đã quét; thanh toán vẫn được ghi đúng.
- **Nên có:** `lineTotal` (thành tiền của dòng, số nguyên đồng). Bỏ trống thì BRG tạm tính theo giá đã biết.
- **Không bắt buộc:** `name` (bỏ trống thì hệ thống tự điền theo mã hàng), `unitPrice` (bỏ trống thì hệ thống tính bằng (`lineTotal` + `discount`) chia `qty`), `discount` (số tiền giảm của dòng).

Vì vậy Dsmart POS chỉ cần gửi **mã hàng, số lượng, thành tiền** từng dòng là đủ để khách thấy bill đúng số đã thu.

**Khuyến mãi hiện trên bill thế nào:**
- Gửi `lineTotal` là thành tiền **đã trừ khuyến mãi của mặt hàng**. Nếu chỉ gửi `lineTotal`, bill hiện đơn giá bình quân (`lineTotal` chia `qty`).
- Muốn bill hiện giá gốc và số tiền giảm của mặt hàng, gửi thêm `unitPrice` (giá gốc) và `discount` (số tiền giảm). Ví dụ giá gốc 30.000, giảm 5.000: `unitPrice` 30000, `discount` 5000, `lineTotal` 25000.
- Giảm giá cấp hóa đơn (voucher, làm tròn, khuyến mãi theo tổng tiền): **không cần gửi riêng**. Hệ thống lấy `amount` trừ tổng các dòng, nếu khác 0 thì hiện dòng "Điều chỉnh theo hóa đơn" để bill cộng đúng và khớp số tiền Dsmart POS thu.
- Bill hiện đúng những gì Dsmart POS gửi, kể cả khi thu ngân thêm hoặc bớt mặt hàng so với giỏ trên điện thoại khách.

**Phản hồi thành công `200`:**

```json
{ "ok": true, "duplicate": false, "transactionId": "SG-Q7-0042", "status": "paid", "amountMatches": true }
```

`duplicate: true` nghĩa là BRG Scan & Checkout đã nhận trước đó (không ghi lần hai). `amountMatches: false` nghĩa là số tiền Dsmart POS thu khác tạm tính của BRG Scan & Checkout. Việc này **bình thường** (khuyến mãi khác), BRG Scan & Checkout vẫn lấy số của Dsmart POS.

### Gửi bổ sung link hóa đơn điện tử (hỗ trợ sẵn, Dsmart POS không dùng)

Dùng khi hóa đơn phát hành sau lúc báo thanh toán, hoặc muốn đổi link. Chỉ nhận cho đơn **đã thanh toán**; gửi lại nhiều lần an toàn, link mới thay link cũ.

`POST /api/pos/v1/baskets/{mã giỏ}/invoice`

```json
{
  "pointCode": "SP-0107",
  "posOrderRef": "POS-20261105-000123",
  "invoiceUrl": "https://<tên-miền-nhà-cung-cấp-hóa-đơn>/tra-cuu/ABC123",
  "transactionUrl": "https://dsmart.vn/giao-dich/POS-20261105-000123"
}
```

- Cần `pointCode`, `posOrderRef` và ít nhất một trong `invoiceUrl`, `transactionUrl`.
- Link không bắt đầu bằng `https://`, có khoảng trắng hoặc dài quá 600 ký tự thì trả `400 BAD_URL`. Thiếu cả hai link thì `400 LINK_REQUIRED`. Đơn chưa thanh toán thì `409 NOT_PAID`.
- Khi **kèm link trong lệnh `paid`** mà link không hợp lệ, BRG vẫn **ghi nhận thanh toán** và bỏ qua link đó, kèm `warnings` trong phản hồi, để lỗi link không làm hỏng việc thu tiền. Dsmart POS sửa link rồi **gửi lại lệnh `paid`** cùng `posOrderRef`, `amount` và link đúng: BRG cập nhật link, không thu tiền hai lần.

### Danh sách lệnh

Dsmart POS chỉ dùng lệnh lấy giỏ dưới đây và lệnh `paid` ở trên. Các lệnh còn lại là phần hỗ trợ sẵn, Dsmart POS không dùng.

| Lệnh | Dùng để |
|------|---------|
| `GET /api/pos/v1/baskets/{mã giỏ}?pointCode=...` | **Lấy danh sách mặt hàng** của giỏ sau khi quét mã QR (mục 2), kèm trạng thái giỏ |
| `POST /api/pos/v1/baskets/{mã giỏ}/invoice` | Gửi bổ sung link hóa đơn điện tử và link giao dịch sau khi đã báo thanh toán |
| `POST /api/pos/v1/baskets/{mã giỏ}/update` | Báo đơn đang tính ở quầy khi thu ngân thêm, bớt hàng (mục 6.1b) |
| `POST /api/pos/v1/baskets/{mã giỏ}/cancelled` | Dsmart POS hủy đơn (mục 6.2, 6.4) |
| `POST /api/pos/v1/baskets/{mã giỏ}/refund` | Hoàn trả một phần sau thanh toán (mục 6.3) |
| `GET /api/pos/v1/health` | Kiểm tra khóa API và kết nối |

### Lỗi

Dạng `{ "error": "MÃ", "message": "…" }`.

| HTTP | Mã lỗi | Ý nghĩa | Dsmart POS làm |
|------|--------|---------|---------|
| 400 | `POINT_REQUIRED` | Thiếu `pointCode` | Gửi lại có `pointCode` |
| 409 | `POINT_MISMATCH` | **Mã điểm không khớp** cửa hàng của giỏ | **Không thử lại, không thanh toán**, báo quản lý |
| 400 | `BAD_AMOUNT`, `BAD_METHOD`, `BAD_PAYMENTS`, `BAD_LINES`, `REF_REQUIRED` | Dữ liệu gửi sai | Sửa rồi gửi lại (không tự thử lại) |
| 401 | `NO_API_KEY`, `BAD_API_KEY` | Khóa thiếu, sai hoặc bị thu hồi | Không thử lại, báo quản lý |
| 404 | `BASKET_NOT_FOUND` | Chưa thấy giỏ với mã này (thường do đọc sai mã giỏ) | Kiểm tra mã giỏ, **thử lại sau vài giây** |
| 409 | `REF_IN_USE` | Giỏ đã gắn với đơn Dsmart POS khác hoặc mã đơn dùng cho giỏ khác | Không thử lại, báo quản lý |
| 409 | `ORDER_CANCELLED` | Đơn đã bị Dsmart POS hủy hoặc hủy sau khi thanh toán | Không thử lại, đối soát tay |
| 5xx, timeout, 429 | | Lỗi tạm thời | **Thử lại** |

## 5. Quy tắc thử lại (bắt buộc với Dsmart POS)

Mạng có thể chập chờn, nên **Dsmart POS phải thử lại cho đến khi BRG Scan & Checkout trả `200`**. BRG Scan & Checkout xử lý gửi trùng an toàn (cùng mã giỏ và cùng `posOrderRef`), nên thử lại không thu tiền hai lần.

- **Lịch:** lần 1 ngay sau khi thu tiền; thử lại sau 5 giây, 30 giây, 2 phút (tổng 4 lần).
- **Sau 4 lần vẫn chưa được:** Dsmart POS giữ đơn trong hàng đợi, thử lại **mỗi 5 phút**, tối đa 24 giờ, và báo quản lý cửa hàng.
- Mọi lần thử gửi **cùng nội dung**.
- Chỉ thử lại với lỗi ở cột "Thử lại" ở mục 4. Lỗi 400, 401, 403, 409 thì dừng và báo người quản lý.
- Khách vẫn hoàn tất được nếu Dsmart POS báo chậm: khách bấm "Đã thanh toán xong", khi Dsmart POS báo sau thì BRG Scan & Checkout cập nhật thành đã thanh toán kèm số tiền thật và bill.

Ví dụ gọi thử:

```bash
curl -X POST "https://scan.hcrc.vn/api/pos/v1/baskets/Q7-LM3K2AB/paid" \
  -H "X-Api-Key: brgpos_xxxxxxxx" -H "Content-Type: application/json" \
  -d '{"posOrderRef":"POS-1","pointCode":"SP-0107","amount":60800,"method":"cash"}'
```

## 6. Khách thay đổi: lấy ít hơn, đổi ý, trả hàng, hủy

**Nguyên tắc: đơn trên Dsmart POS là bản đúng.** BRG Scan & Checkout chỉ ghi lại theo Dsmart POS. Dsmart POS chỉ cần báo kết quả thực tế, không cần báo "khách đã bớt gì". Bảng dưới là bốn tình huống thường gặp.

> **Dsmart POS chỉ dùng lệnh lấy giỏ và lệnh `paid`** (từ phiên bản 6.1), nên các lệnh `update`, `cancelled`, `refund` ở mục 6.1b đến 6.5 là phần BRG hỗ trợ sẵn để tham khảo, Dsmart POS **không phải làm**.

| # | Tình huống | Dsmart POS làm | Kết quả |
|---|-----------|---------|---------|
| 1 | Khách lấy ít hơn hoặc nhiều hơn số đã quét (ví dụ quét 10 lấy 8; hoặc quét 8 lấy 10, mục 6.1c; chưa thu tiền) | Sửa đơn trên Dsmart POS, thu tiền theo hàng thực mua, báo **thanh toán** với các dòng thực mua. **Không cần hủy** | Báo thành công. Bill và doanh thu theo Dsmart POS |
| 2 | Khách đổi ý cả đơn (chưa thu tiền) | Hủy đơn trên Dsmart POS, không báo BRG | Khách bấm "Tiếp tục mua sắm" để sửa giỏ (sau 5 phút kể từ lần thu ngân quét gần nhất), hoặc chờ mã hết hạn (30 phút), rồi thanh toán lại bằng mã giỏ mới |
| 3 | Khách trả **một phần** hàng sau khi đã thanh toán | Hoàn tiền phần trả lại trên Dsmart POS, không báo BRG | Bill và doanh thu trên BRG giữ số lúc thanh toán (tham khảo), số đúng lấy từ Dsmart POS |
| 4 | Hủy hoặc hoàn **toàn bộ** sau khi đã thanh toán | Hoàn toàn bộ trên Dsmart POS, không báo BRG | Như tình huống 3: BRG giữ số lúc thanh toán, số đúng lấy từ Dsmart POS |

### 6.1 Khách quét 10 mặt hàng, chỉ lấy 8 (chưa thanh toán)

Đây **không phải hủy**. Thu ngân bỏ các mặt hàng khách không lấy khỏi đơn trên Dsmart POS, thu tiền theo hàng thực mua, rồi báo thanh toán như bình thường. Chỉ cần `lines` và `amount` phản ánh **hàng thực mua**:

Ví dụ: khách quét 6 hộp sữa và 4 gói mì (10 mặt hàng), ở quầy chỉ lấy 5 hộp sữa và 3 gói mì (8 mặt hàng):

```json
{
  "pointCode": "SP-0107",
  "posOrderRef": "POS-20261105-000123",
  "amount": 100000,
  "method": "cash",
  "lines": [
    { "barcode": "8936036123456", "qty": 5, "lineTotal": 70000 },
    { "barcode": "8934567890123", "qty": 3, "lineTotal": 30000 }
  ]
}
```

- BRG trả `200`, `status: "paid"`. Không có lỗi vì số lượng ít hơn giỏ khách.
- **Bill** của khách hiện đúng 8 mặt hàng Dsmart POS gửi. **Doanh thu** là số Dsmart POS thu.
- **Quản trị** thấy mục "Khác với giỏ khách quét" trong chi tiết giao dịch (ví dụ sữa 6 thành 5, mì 4 thành 3), để theo dõi khách quét nhiều hơn lấy hoặc thu ngân điều chỉnh ở quầy.
- Trường hợp khách **lấy thêm** mặt hàng ở quầy cũng tương tự: Dsmart POS thêm vào đơn và báo đủ các dòng.
- Nếu Dsmart POS **không gửi `lines`**, BRG chỉ biết tổng tiền và bill sẽ hiện giỏ khách quét (10 mặt hàng) kèm ghi chú "chưa có bill chính thức". Vì vậy Dsmart POS **nên luôn gửi `lines`**.

### 6.1b Khách lấy thêm mặt hàng so với mã QR, điện thoại báo thế nào

Khi khách lấy **thêm** (hoặc đổi số lượng) ở quầy, đơn Dsmart POS nhiều hơn giỏ khách đã quét. Dsmart POS **không cần làm gì đặc biệt để thu tiền**, chỉ cần báo `paid` với đủ các dòng thực mua (phần b). Phần a là lệnh hỗ trợ sẵn, Dsmart POS không dùng:

**a) Trước khi thanh toán: lệnh cập nhật đơn đang tính** (hỗ trợ sẵn, Dsmart POS không dùng)

`POST /api/pos/v1/baskets/{mã giỏ}/update`

```json
{
  "pointCode": "SP-0107",
  "posOrderRef": "POS-20261105-000123",
  "amount": 108500,
  "lines": [
    { "barcode": "8936036123456", "qty": 2, "lineTotal": 58000 },
    { "barcode": "8934567890123", "qty": 1, "lineTotal": 12500 },
    { "barcode": "8936000000007", "qty": 1, "lineTotal": 38000 }
  ]
}
```

- `lines` là **toàn bộ đơn đang tính trên Dsmart POS** (không chỉ phần thêm). `amount` là tổng Dsmart POS đang tính, bỏ trống thì hệ thống cộng các dòng.
- Gửi **mỗi khi thu ngân thêm, bớt hoặc đổi số lượng**; lần sau thay lần trước. Không thay cho lệnh báo thanh toán và **không khóa giỏ** của khách.
- Phản hồi: `{ "ok": true, "itemCount": 4, "total": 108500, "differsFromPhone": true }`.
- **Điện thoại khách tự hiện (vài giây)** thẻ **"Thu ngân đã cập nhật đơn tại quầy"** liệt kê từng mặt hàng: *Thêm 1*, *Bớt 1*, *Số lượng 1 thành 2*, kèm "Đơn tại quầy: 4 mặt hàng, tạm tính 108.500₫. Số tiền cuối cùng theo máy tính tiền".
- Lỗi: `409 NOT_UPDATABLE` nếu đơn đã thanh toán hoặc giỏ không còn chờ; `400 BAD_LINES`, `BAD_AMOUNT`, `POINT_REQUIRED`; `409 POINT_MISMATCH`.

**b) Sau khi thanh toán: lệnh báo thanh toán** (bắt buộc, như mọi đơn)

Dsmart POS báo `paid` với **đủ các dòng thực mua** (kể cả mặt hàng thêm). Điện thoại khách:
- Hiện "Đã hoàn thành thanh toán" với **"Thực mua · 4 mặt hàng"** và số tiền Dsmart POS thu.
- Hiện thẻ **"Đơn ở quầy khác giỏ bạn đã quét"** liệt kê mặt hàng thêm, bớt, đổi số lượng.
- Bill theo đơn Dsmart POS. Quản trị thấy mục "Khác với giỏ khách quét".

### 6.1c Khách quét 8, lấy thực tế 10 (hai mặt hàng không quét)

Đây là trường hợp khách **lấy thừa so với số đã quét**: hai mặt hàng nằm trong túi nhưng không có trong giỏ khách đã quét (quên quét, cố ý không quét, hoặc nhặt thêm sau khi tạo mã).

**Phân tích: ai phát hiện được?**

| Bên | Biết gì | Phát hiện được không |
|-----|---------|----------------------|
| Điện thoại / BRG | Chỉ biết những gì khách quét | **Không.** Mặt hàng chưa quét thì BRG hoàn toàn không có dữ liệu |
| Dsmart POS và thu ngân | Hàng thực tế trên quầy | **Có**, nhưng chỉ khi thu ngân đối chiếu túi hàng với số mặt hàng hiển thị |

BRG **không tự chặn** được việc này. Việc phát hiện luôn nằm ở quầy thu ngân. BRG làm hai việc: (1) giúp thu ngân dễ đối chiếu, (2) ghi nhận và thống kê để quản lý thấy.

**Dsmart POS làm gì (khi thu ngân phát hiện hàng thừa)**

1. Quét thêm hai mặt hàng đó vào đơn trên Dsmart POS, thu tiền theo đơn đầy đủ 10 mặt hàng.
2. Báo `paid` với **đủ các dòng thực mua** (10 mặt hàng) và `amount` là số đã thu.

Không có mã lỗi riêng và không cần cờ đặc biệt: Dsmart POS cứ báo đúng đơn thực tế. BRG tự so sánh với giỏ khách quét. Nếu thu ngân **không** phát hiện thì Dsmart POS không có gì để báo, đơn vẫn là 8 mặt hàng và BRG không có cách biết.

**BRG hiển thị và ghi nhận**

- **Điện thoại khách** (sau khi thanh toán): "Thực mua · 10 mặt hàng" và thẻ **"Đơn ở quầy khác giỏ bạn đã quét"**, liệt kê hai mặt hàng *Thêm*.
- **Chi tiết giao dịch (quản trị)**: mục "Khác với giỏ khách quét" ghi từng mặt hàng thêm.
- **Báo cáo và "Hôm nay"**: các chỉ số **"Giao dịch có hàng thêm"**, **"Số hàng thêm ở quầy"**, **"Giá trị hàng thêm"** (tính theo đơn giá bình quân trên dòng Dsmart POS) và **tỷ lệ giao dịch có hàng thêm**. Bản CSV có các cột tương ứng. Cột "Giao dịch bớt hàng" thể hiện chiều ngược lại (quét nhiều hơn lấy).

**Cách giảm thất thoát**

- Màn hình QR của khách luôn hiện **số mặt hàng** (ví dụ "Tạm tính · 8 mặt hàng") để thu ngân đếm nhanh túi hàng.
- Thu ngân đối chiếu số mặt hàng trước khi thu tiền; kiểm tra ngẫu nhiên một số túi.
- Quản lý theo dõi tỷ lệ "có hàng thêm" theo cửa hàng, theo ngày: cao bất thường thường là khách quên quét hàng loạt (biển hướng dẫn chưa tốt) hoặc điểm thu ngân chưa kiểm tra. Hàng chưa quét **không bao giờ** nằm trong số liệu này, nên vẫn cần kiểm kê định kỳ.
- Không dùng BRG để "bắt" khách: BRG chỉ ghi nhận chênh lệch khi Dsmart POS đã báo.

### 6.2 Khách đổi ý cả đơn, chưa thu tiền: lệnh hủy (hỗ trợ sẵn, Dsmart POS không dùng)

`POST /api/pos/v1/baskets/{mã giỏ}/cancelled`

```json
{ "pointCode": "SP-0107", "posOrderRef": "POS-20261105-000123", "reason": "Khách đổi ý" }
```

Giỏ về trạng thái đang quét. Điện thoại khách báo "Thu ngân đã hủy đơn", giỏ còn nguyên để khách sửa, rồi thanh toán lại bằng mã giỏ mới. Gửi lệnh nhiều lần là an toàn (`"duplicate": true`).

### 6.3 Khách trả một phần hàng sau khi đã thanh toán: lệnh hoàn trả (hỗ trợ sẵn, Dsmart POS không dùng)

`POST /api/pos/v1/baskets/{mã giỏ}/refund`

```json
{
  "pointCode": "SP-0107",
  "posOrderRef": "POS-20261105-000123",
  "refundRef": "RF-20261105-000045",
  "amount": 30000,
  "method": "cash",
  "reason": "Khách trả 1 hộp sữa",
  "lines": [ { "barcode": "8936036123456", "qty": 1, "amount": 30000 } ]
}
```

| Trường | Bắt buộc | Ý nghĩa |
|--------|----------|---------|
| `pointCode` | Có | Mã điểm của cửa hàng Dsmart POS đang bán |
| `posOrderRef` | Có | Mã đơn Dsmart POS của đơn đã thanh toán |
| `refundRef` | **Có** | Mã **lần hoàn** trên Dsmart POS. **Khóa chống trùng**: báo lại cùng mã thì không ghi lần hai |
| `amount` | **Có** | Số tiền hoàn lần này, số nguyên đồng, lớn hơn 0 |
| `method` | Không | Cách hoàn: `cash`, `qr_transfer`, `card`, `ewallet` (mặc định `cash`) |
| `reason` | Không | Lý do |
| `lines` | Nên có | Các dòng trả lại: `barcode` (mã hàng), `qty`, `amount` (tiền hoàn của dòng). Có thì bill hiện đúng mặt hàng đã trả |

Phản hồi: `{ "ok": true, "duplicate": false, "refunded": 30000, "remaining": 30000, "status": "paid" }`.

- **Hoàn nhiều lần được**, mỗi lần một `refundRef` khác. Tổng các lần hoàn không được vượt số tiền đã thu.
- Đơn vẫn là "đã thanh toán". **Doanh thu giảm đúng số tiền hoàn** (khoản hoàn ghi thành dòng âm trong thanh toán).
- Bill của khách hiện thêm "Đã hoàn trả" kèm các mặt hàng đã trả và **"Thực thanh toán"** = tổng thanh toán trừ phần đã hoàn.
- Hoàn đủ số tiền đã thu thì đơn tự thành "đã hủy" (giống tình huống 4).

| Lỗi | Ý nghĩa | Dsmart POS làm |
|-----|---------|---------|
| 400 `REFUND_REF_REQUIRED`, `BAD_AMOUNT`, `BAD_LINES`, `BAD_METHOD` | Dữ liệu gửi sai | Sửa rồi gửi lại, không tự thử lại |
| 409 `NOT_REFUNDABLE` | Đơn chưa thanh toán | Dùng lệnh hủy (6.2) |
| 409 `REFUND_TOO_LARGE` | Số hoàn vượt số tiền còn lại | Kiểm tra số tiền, không thử lại |
| 409 `REFUND_REF_IN_USE` | Mã lần hoàn đã dùng với số tiền khác | Dùng mã mới nếu là lần hoàn mới |
| 409 `ORDER_CANCELLED` | Đơn đã bị hủy | Không thử lại |
| 409 `POINT_MISMATCH` | Sai mã điểm | Không thử lại, không hoàn |

Lỗi mạng, `5xx`, `429`, `404 BASKET_NOT_FOUND` thì thử lại theo quy tắc ở mục 5, vì lệnh hoàn an toàn khi gửi lại.

### 6.4 Hủy hoặc hoàn toàn bộ sau khi đã thanh toán (hỗ trợ sẵn, Dsmart POS không dùng)

Gọi lệnh `cancelled` như 6.2 (hoặc `refund` đủ số tiền đã thu). Đơn thành "đã hủy", khoản thu bị trừ khỏi doanh thu, điện thoại khách báo "Đơn này đã được hủy", bill không còn xem được.

### 6.5 Các trường hợp khác

- **Khách bấm "Tiếp tục mua sắm" trên điện thoại** (đã bấm Thanh toán nhưng muốn lấy thêm hàng): điện thoại hỏi xác nhận, rồi hủy mã QR hiện tại và trả khách về màn quét, giỏ hàng giữ nguyên. Khách quét thêm rồi bấm Thanh toán lại để có **mã giỏ mới**.
  - Nếu Dsmart POS **mới chỉ quét mã** (chưa báo thanh toán): giỏ tạm khóa **5 phút** kể từ lần lấy giỏ gần nhất (từ bản 7.3), điện thoại báo thu ngân đang tính tiền. Hết 5 phút khách tiếp tục được, khi đó mã QR cũ thành `cancelled`. Nếu thu ngân vẫn thu tiền theo mã cũ và báo `paid`, BRG **vẫn nhận** (tiền đã thu là thật), không ảnh hưởng giỏ mới của khách.
  - Nếu Dsmart POS **đã gửi lệnh cập nhật đơn** (mục 6.1b, Dsmart POS không dùng): BRG chặn, điện thoại báo "Thu ngân đang xử lý đơn này, chưa tiếp tục mua sắm được. Hãy báo thu ngân hủy đơn rồi thử lại". Muốn cho khách tiếp tục, Dsmart POS gọi lệnh `cancelled` (mục 6.2) rồi khách bấm lại.
- **Dsmart POS hủy hoặc hoàn trả đơn mà máy chủ không có giỏ này** (ví dụ mã giỏ đọc sai): lệnh hủy trả `200` kèm `"status": "unknown"` (không có gì để hủy, Dsmart POS không cần thử lại). Lệnh hoàn trả thì trả `404 BASKET_NOT_FOUND`, Dsmart POS thử lại sau.
- **Đổi hàng:** xử lý trên Dsmart POS như trả phần đổi (không báo BRG), rồi khách quét giỏ mới cho hàng mới.
- Sau khi Dsmart POS đã hủy một đơn mà còn báo thanh toán cho chính đơn đó thì BRG từ chối (`ORDER_CANCELLED`). Muốn thu lại, khách khóa giỏ với mã giỏ mới.
- Mọi lệnh hủy và hoàn trả đều bắt buộc có `pointCode` đúng, và dùng quy tắc thử lại ở mục 5.

### 6.6 Giỏ bị bỏ quên: khi nào tự hết hạn

Khách có thể quét rồi bỏ đi, hoặc bấm Thanh toán nhưng không ra quầy. BRG tự dọn, máy chủ kiểm tra **mỗi phút**:

| Tình trạng giỏ | Hạn | Điều xảy ra |
|----------------|-----|-------------|
| Khách đang quét, **chưa bấm Thanh toán** | **3 giờ** không có thao tác (`CART_TTL_HOURS`) | Giỏ được đóng ("bỏ quên"). Chưa có đơn nên không ảnh hưởng doanh thu và Dsmart POS |
| Khách **đã bấm Thanh toán** (đã có mã QR) nhưng chưa thanh toán | **30 phút** (`LOCKED_TTL_MINUTES`) | **Đơn bị hủy**, mã QR hết hạn (trạng thái `cancelled`, lý do `expired`). **Giỏ hàng vẫn được giữ**, điện thoại khách báo "Mã QR đã hết hạn, bấm Thanh toán để tạo mã mới" |

- Mốc 30 phút tính từ lần cuối có động thái: lúc khách bấm Thanh toán, lúc thu ngân quét giỏ lần đầu, lúc Dsmart POS nhận giỏ, hoặc lúc Dsmart POS gửi lệnh cập nhật đơn (mục 6.1b). Thu ngân đang xử lý thì giỏ chưa bị coi là bỏ quên: quét lại mã gần cuối hạn thì mã còn hiệu lực ít nhất 5 phút kể từ lần quét đó.
- Giỏ vừa hết hạn 30 phút được trả về trạng thái "đang quét", rồi theo hạn 3 giờ. Nếu khách không quay lại, giỏ đóng sau đó.
- **Dsmart POS không cần làm gì** khi giỏ hết hạn. Lệnh lấy giỏ `GET /api/pos/v1/baskets/{mã giỏ}?pointCode=...` trả `status: "cancelled"` kèm `reason: "expired"`, và khi đó **không tạo đơn**.
- **Nếu Dsmart POS vẫn báo `paid` cho mã đã hết hạn** (ví dụ khách trả tiền ở phút thứ 40): BRG **vẫn nhận** và ghi doanh thu, vì tiền đã thu thật. Trường hợp này được ghi riêng trong nhật ký để đối soát. Hàng đã trả tiền được bỏ khỏi giỏ của khách để không bị thu lần hai; phần khách quét thêm được giữ lại ở giỏ mới.
- Trong mã QR có **giờ tạo** (mục 2). Dsmart POS có thể cảnh báo thu ngân khi mã quá 30 phút, nhưng không bắt buộc, vì lệnh lấy giỏ đã báo `status`.
- Hai hạn đổi được bằng biến môi trường, xem hướng dẫn triển khai.

## 7. Bill khách xem

- Khách xem bill ngay trong ứng dụng web và tải bản **PDF**. Bill lưu trên điện thoại để xem lại khi mất mạng; tải PDF cần mạng.
- Nội dung bill lấy từ `lines` và `amount` Dsmart POS gửi, kèm mã đơn Dsmart POS. Không in giấy.
- Bill có nút **Xem hóa đơn điện tử** và **Xem chi tiết giao dịch** (link Dsmart POS gửi kèm). Cũng có trong màn hình sau thanh toán, email và bill PDF.

## 8. Danh sách kiểm tra khi tích hợp

- [ ] Dsmart POS quét được mã QR mẫu `docs/mau/qr-gio-hang-mau.svg` và đọc ra đúng 2 dòng hàng, mã điểm `SP-0107`, mã giỏ `Q7-LM3K2AB`.
- [ ] Dsmart POS kiểm tra CRC16 và từ chối khi chuỗi bị sửa một ký tự.
- [ ] Quét cùng một mã QR hai lần không tạo hai đơn.
- [ ] **Mã điểm trong mã QR khác mã điểm cửa hàng của Dsmart POS thì Dsmart POS từ chối ngay**, không tạo đơn, không thu tiền.
- [ ] Báo thanh toán thiếu `pointCode` bị từ chối (400), sai `pointCode` bị từ chối (409 `POINT_MISMATCH`).
- [ ] Báo thanh toán lần 1 trả `duplicate: false`, lần 2 trả `duplicate: true`, không thu hai lần.
- [ ] Ngắt mạng giữa chừng: Dsmart POS thử lại theo lịch ở mục 5 và cuối cùng báo được.
- [ ] Số tiền Dsmart POS tính khác tạm tính vẫn báo được bình thường.
- [ ] Khách quét nhiều hơn số lấy: Dsmart POS báo thanh toán với các dòng thực mua, bill hiện đúng hàng thực mua.
- [ ] Khách lấy thêm ở quầy: Dsmart POS báo thanh toán với đủ các dòng thực mua, điện thoại hiện "Đơn ở quầy khác giỏ bạn đã quét".
- [ ] Mặt hàng "chưa có giá" (`sku` là `null`): Dsmart POS gửi lại `barcode` trong `lines`, bill không báo khác giỏ.
- [ ] Báo thanh toán sai dữ liệu (ví dụ `method` lạ) bị từ chối 400, giỏ không bị khóa, gửi lại đúng thì nhận.
- [ ] Khách thấy "Đã hoàn thành thanh toán" và bill khớp với bill Dsmart POS.

## Ghi chú bảo mật và quy tắc mới (từ phiên bản 3.5)

- **`posOrderRef` duy nhất theo từng cửa hàng:** hai cửa hàng có thể cùng gửi `HD0001`. BRG tra theo (cửa hàng, mã đơn).
- **Mã giỏ** luôn bắt đầu bằng mã chi nhánh (`<mã chi nhánh>-<11 ký tự>`, tối đa 18 ký tự). Mã sai chi nhánh bị từ chối ngay khi điện thoại khóa giỏ.
- **`amount`** của `/paid` tối đa 2.000.000.000 đồng (`400 BAD_AMOUNT` nếu vượt). Số lệch xa tạm tính vẫn được ghi nhận nhưng đánh dấu bất thường trong nhật ký.
- **Thanh toán đến sau khi giỏ đã bị nhả hoặc khách sửa giỏ** vẫn được ghi nhận (tiền đã thu thật). Chỉ từ chối khi chính Dsmart POS đã gửi `cancelled`.
- **Khóa API:** nên tạo **mỗi cửa hàng một khóa** (khóa dùng cho mọi chi nhánh có rủi ro cao hơn nếu bị lộ). Giới hạn tốc độ rất rộng (khoảng 3.000 lượt mỗi phút mỗi địa chỉ IP); vượt thì `429` kèm `Retry-After`, Dsmart POS thử lại theo quy tắc ở mục 5.

## Làm rõ theo đối tác Dsmart (từ phiên bản 3.8)

- **Nhiều hình thức thanh toán:** `/paid` nhận `payments: [{ method, amount }]` (tối đa 6 phần, tổng bằng `amount`) thay cho `method`; đơn lưu `method = mixed`, bill hiện "Nhiều hình thức". Sai tổng trả `400 BAD_PAYMENTS`.
- **Giá từng dòng:** nên gửi `unitPrice`, `discount`, `lineTotal` trong `lines` để bill khớp số thực thu.
- **`transactionUrl` tùy chọn:** quản trị cấu hình mẫu link (`PUT /api/a/pos/links`, ví dụ `https://dsmart.vn/giao-dich/{posOrderRef}`); BRG tự dựng khi POS không gửi.
- **`/refund` theo `sku`:** `lines: [{ sku, qty, amount }]`, không hoàn quá số lượng đã bán (`409 REFUND_TOO_LARGE`); `reason` có thể bỏ trống.
- **`/update` và `/cancelled`** không bắt buộc với Dsmart POS. `/paid` gửi muộn (cuối ngày) vẫn được nhận kể cả khi giỏ đã quá hạn 30 phút hoặc bị quản lý nhả (ghi nhật ký "thanh toán sau khi hủy"). `invoiceUrl` có thể null (Dsmart POS không dùng `/invoice`, nên link chưa có thì để trống).

## Quy tắc chặt hơn (từ phiên bản 3.9)

- **Link hóa đơn / giao dịch:** chỉ nhận `https://`, tối đa 600 ký tự, không chứa `user@` trong địa chỉ, không có ký tự điều khiển, ký tự ẩn hoặc đảo chiều, dấu nháy, `<`, `>`, `\`. Link sai bị bỏ qua và trả kèm `warnings` (lệnh `/invoice` thì trả `400 BAD_URL`).
- **Hoàn trả theo dòng:** `sku` (hoặc `barcode`) phải đúng mặt hàng có trong đơn đã bán, **không phân biệt hoa thường thì không nhận ra** (gửi đúng SKU_ID); tổng `amount` các dòng phải bằng `amount` của lệnh hoàn, nếu không trả `400 BAD_LINES`. Tổng số lượng hoàn không vượt số lượng đã bán (`409 REFUND_TOO_LARGE`).
- **Báo thanh toán lặp:** gửi lại lệnh `paid` cho đơn đã thanh toán với `amount` khác số đã ghi thì trả `409 PAID_MISMATCH` (cùng số tiền thì `duplicate: true` như trước).
- **Mã đơn trùng giữa nhiều cửa hàng** khi dùng khóa không gắn chi nhánh: trả `409 AMBIGUOUS_REF`; hãy gọi theo mã giỏ (`/baskets/{mã giỏ}/...`).
- `refund` và `invoice` chỉ tra cứu, **không còn "nhận" giỏ**: gọi nhầm không làm khóa giỏ của khách.
- Giỏ thuộc chi nhánh khác khóa API trả `404 BASKET_NOT_FOUND` (không còn `403`) để không lộ mã giỏ có thật.
- Mọi số tiền trong dòng (`unitPrice`, `discount`, `lineTotal`, `amount`) tối đa 2.000.000.000.

## Mã đơn duy nhất trong từng cửa hàng (từ phiên bản 4.0)

`posOrderRef` duy nhất theo cặp (cửa hàng, mã đơn), được bảo đảm cả ở tầng CSDL (chỉ mục UNIQUE `idx_tx_store_pos_ref`, SQLite và SQL Server). Cửa hàng khác nhau được dùng cùng mã đơn. Hai lệnh đến cùng lúc với cùng mã đơn cho hai giỏ khác nhau thì lệnh sau nhận `409 REF_IN_USE`. API gửi cho Dsmart POS không đổi. Hệ thống đang chạy mà đã có đơn trùng mã trong cùng cửa hàng thì khi khởi động BRG in cảnh báo kèm danh sách và bỏ qua chỉ mục, không tự sửa dữ liệu.

## Cấu hình thời gian và giới hạn giỏ hàng (từ phiên bản 4.9)

Trang quản trị **Giỏ hàng: thời gian & giới hạn** cho quản trị chuỗi đặt 6 giá trị chung cho toàn chuỗi và ghi đè riêng từng chi nhánh (`GET/PUT /api/a/cart-limits`, `PUT /api/a/cart-limits/stores/{mã chi nhánh}`): hạn chờ thanh toán tại quầy (mặc định 30 phút), hạn giữ sau khi đã thanh toán (180 phút), hạn không thao tác (3 giờ), thời gian tối đa một lần mua sắm (0 = không giới hạn), số mã hàng khác nhau tối đa (200), số lượng tối đa mỗi mã (99). Giá trị riêng của chi nhánh ưu tiên hơn giá trị chung; các biến môi trường cũ (`LOCKED_TTL_MINUTES`, `RECEIPT_TTL_MIN`, `CART_TTL_HOURS`, `MAX_CART_ITEMS`) vẫn là mặc định khi chưa cấu hình. Quản trị chi nhánh chỉ xem. **API gửi cho Dsmart POS không đổi**; Dsmart POS báo thanh toán muộn sau khi giỏ đã tự giải phóng vẫn được nhận.

## Luân chuyển khóa API và link API gửi đối tác (từ phiên bản 5.1)

- **Luân chuyển khóa:** ở mục Tích hợp, bấm "Luân chuyển" trên một khóa để tạo khóa mới cùng tên và phạm vi (`POST /api/a/pos/keys/{id}/rotate`, `graceHours` là 0, 1, 24 hoặc 168). Khóa mới hiện một lần kèm nút sao chép. Khóa cũ vẫn dùng được trong thời gian chuyển tiếp rồi tự vô hiệu (`expires_at`), hoặc thu hồi ngay khi chọn 0. Khóa đang chuyển tiếp không luân chuyển tiếp được (`409 ALREADY_ROTATING`).
- **Link API gửi đối tác:** thẻ "Dsmart POS gọi vào BRG" có nút "Hiện link API gửi đối tác": địa chỉ cơ sở và link đầy đủ của từng lệnh (lấy giỏ, báo thanh toán, kiểm tra kết nối), mỗi link có nút sao chép, và một nút chép cả bộ kèm cách xác thực `X-Api-Key`. Khóa API không nằm trong nội dung sao chép, gửi riêng cho đối tác.
- **API gửi cho Dsmart POS không đổi.**

## Xuất PDF mã QR chi nhánh và trạng thái tra giá (từ phiên bản 5.4)

- **Xuất PDF mã QR:** trang Chi nhánh có nút "Xuất PDF mã QR" (`GET /api/a/stores/qr.pdf?layout=page|grid&ids=...`): chọn tất cả, các chi nhánh đang lọc hoặc từng chi nhánh; bố cục mỗi chi nhánh một trang A4 hoặc 6 mã mỗi trang. Tên chi nhánh in bên dưới mã. Tên file `ma-qr-code-<ngày>.pdf`. Quản trị chi nhánh chỉ xuất được chi nhánh của mình.
- **Cảnh báo "Dữ liệu Dsmart POS đang chậm" không còn cho chi nhánh dùng giỏ QR** (BRG không đồng bộ cả danh mục, giá tra từng mặt hàng qua API giá). Tổng quan chuỗi hiện dòng trạng thái tra giá: đang hoạt động (kèm lần tra gần nhất) hoặc lỗi API giá (kèm lý do). Trạng thái tra giá lưu trong bộ nhớ nên chỉ có sau khi máy chủ khởi động và có lần tra giá đầu tiên.
- **API gửi cho Dsmart POS không đổi.**

## Link hóa đơn điện tử để khách tự khai báo (từ phiên bản 5.5)

Khách mua tự phục vụ không khai báo thông tin xuất hóa đơn trên ứng dụng BRG và BRG không gửi thông tin đó cho Dsmart POS, nên `invoiceUrl` phải là **link riêng của đúng bill** (ứng với `posOrderRef` vừa báo): khách bấm "Xem hóa đơn điện tử" (ứng dụng và email bill; bill PDF có link bấm được) thì mở thẳng cổng hóa đơn của nhà cung cấp, **đăng nhập hoặc xác thực** rồi tự khai báo (tên đơn vị, mã số thuế, địa chỉ, email) và nhận hóa đơn. **Link do Dsmart POS tạo và gửi sang** (Dsmart POS có thông tin bill và hóa đơn); BRG không tự dựng, không tra cứu và không gọi hệ thống hóa đơn để lấy link, chỉ chuyển link cho khách. Trên ứng dụng giỏ QR BRG không thu thập hay gửi cho Dsmart POS thông tin khai báo của khách. Link nên còn hiệu lực đủ lâu (đề nghị tối thiểu 30 ngày), khó đoán và chỉ mở được bill của chính khách. Hóa đơn xuất cuối ngày: gửi link khai báo ngay trong lệnh `paid` nếu cổng hỗ trợ, hoặc để trống nếu chưa có (Dsmart POS không dùng `/invoice`; lệnh đó chỉ là tùy chọn). Xem mục 4.1 của tài liệu API gửi đối tác. **API không đổi.**

Dsmart POS gửi link cho BRG theo một trong hai cách: kèm trong lệnh `paid` (trường `invoiceUrl`), hoặc (tùy chọn, hiện Dsmart POS không dùng) gửi riêng sau bằng `POST /api/pos/v1/baskets/{mã giỏ}/invoice` (`pointCode`, `posOrderRef`, `invoiceUrl`; gửi lại nhiều lần được, link mới thay link cũ; `409 NOT_PAID` nếu chưa báo thanh toán). Chi tiết ở mục 4.1 của tài liệu API gửi đối tác.

## Phạm vi tích hợp với Dsmart POS: chỉ 2 lệnh (từ phiên bản 6.1)

Dsmart POS (Daisy) chốt chỉ dùng **hai API**: `GET /api/pos/v1/baskets/{mã giỏ}?pointCode=...` (lấy giỏ hàng) và `POST /api/pos/v1/baskets/{mã giỏ}/paid` (báo thanh toán thành công sau khi đã xử lý xong trên Dsmart POS). Các lệnh `update`, `invoice`, `cancelled`, `refund` và `health` vẫn hỗ trợ sẵn nhưng Dsmart POS **không dùng** vì không cần thiết và làm chậm thu ngân. Tài liệu `brg-api-dsmart-pos.docx` (bản 2.4) coi chúng là phụ lục.

- **Lệnh báo thanh toán gọi ngầm** sau khi thu tiền: thu ngân không chờ kết quả. Lỗi thì Dsmart POS gửi lại ở nền (cùng nội dung); BRG vẫn nhận báo muộn hoặc gửi tay.
- **`sku` là SKU_ID** trong cơ sở dữ liệu Dsmart POS (cùng mã `maHang` của API giá). `barcode` để đối chiếu; mặt hàng "chưa có giá" có `sku` là `null` thì Dsmart POS phải gửi lại `barcode` trong `lines`.
- **Lệnh lấy giỏ tạm khóa sửa giỏ 5 phút** (từ bản 7.3): tính từ lần lấy giỏ gần nhất, để đơn ở quầy không khác giỏ trên điện thoại. Kết quả trả về cho Dsmart POS không đổi, lấy lại giỏ và báo `paid` lúc nào cũng được. Hết 5 phút mà chưa thanh toán thì khách bấm "Tiếp tục mua sắm" được. Quá 10 phút chưa có `paid` thì giỏ hiện ở tab "Cần xử lý" của trang Đơn Dsmart POS.
- **Mỗi lần thu ngân quét là một lần gọi lệnh lấy giỏ.** Dsmart POS không tự động gọi lặp lại ở nền, vì mỗi lần gọi thành công tính lại 5 phút khóa sửa giỏ. Quét lỗi (mất mạng, hết thời gian chờ, `5xx`, `404`) thì thu ngân quét lại, không giới hạn số lần, cho đến khi lấy được giỏ.
- **Ngày ghi nhận bill và doanh thu** (từ bản 7.4) là ngày thu ngân quét mã giỏ. Báo `paid` đến muộn sang ngày khác thì bill và doanh thu trên BRG vẫn tính vào ngày quét (lần lấy giỏ gần nhất); báo trong ngày thì dùng giờ BRG nhận báo. Dsmart POS không phải gửi thêm trường nào.
- **Tiền là số nguyên đồng**, không nhận số lẻ (400 `BAD_AMOUNT`/`BAD_PAYMENTS`/`BAD_LINES`). Dsmart POS làm tròn theo hóa đơn thật; phần chênh hiện thành dòng "Điều chỉnh theo hóa đơn" trên bill.
- **Link hóa đơn** (`invoiceUrl`, từ module m-invoice của Dsmart POS) chỉ gửi kèm lệnh `paid`; chưa có thì để trống, thanh toán vẫn thành công và khách không thấy nút "Xem hóa đơn điện tử".
- **Trả hàng sau thanh toán:** không có lệnh `refund` thì BRG không biết; bill và doanh thu trên BRG giữ số lúc thanh toán (tham khảo), số đúng lấy từ Dsmart POS.
- **Hàng PLU, hàng cân ký:** `qty` trong giỏ luôn là số nguyên 1 đến 99, là số túi khách quét chứ không phải số kg. Mã hàng có đơn vị kg: `unitPrice` là giá 1 kg, không tính vào `total`; thu ngân cân lại, Dsmart POS tính tiền và gửi số kg ở `qty` trong `lines` (nhận số lẻ). Nhãn cân mà hệ thống giá không có mã đó vào giỏ dạng "chưa có giá" với `qty` 1 và `barcode` nguyên văn. Cách đọc khối lượng trên nhãn cân chờ hai bên chốt
