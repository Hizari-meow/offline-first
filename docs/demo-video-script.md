# Kịch bản Video Demo — Offline-First Sync Hai Thiết Bị

Mục tiêu: Chứng minh ứng dụng hoạt động **100% khi offline**, giải quyết xung đột cấp trường (**Per-field LWW + HLC**) khi **hai thiết bị cùng sửa một giao dịch ở hai trường khác nhau**, và bảo đảm server xử lý idempotent khi mất mạng giữa chừng.

## Chuẩn bị (~1 phút)

1. Mở 2 thiết bị Android (cài bản APK `production-apk` hoặc Expo Go trỏ tới API HTTPS thật).
2. Cả 2 máy đăng nhập **cùng một tài khoản** và đồng bộ xong ban đầu (thấy cùng danh sách ví **Tiền mặt** và giao dịch mẫu `G0 = 50.000đ`, ghi chú `"Ăn sáng"`).
3. Tùy chọn mở sẵn log Render Dashboard (hoặc màn hình terminal backend) ở nửa còn lại của màn hình quay để thấy request `/sync/push` và `/sync/pull`.

## Các bước quay (~2 phút 30 giây)

1. **Pha 1 — Chỉnh sửa ngoại tuyến trên Máy A (0:00 – 0:45):**
   - Bật **Chế độ máy bay (Airplane Mode)** trên Máy A.
   - Mở giao dịch `G0`, sửa **số tiền** từ `50.000đ` thành **`75.000đ`** (giữ nguyên ghi chú `"Ăn sáng"`), bấm **Lưu**.
   - Tạo thêm 1 giao dịch mới `G1 = 30.000đ`, ghi chú `"Cà phê"`.
   - Mở tab **Cài đặt**, chỉ vào trạng thái đồng bộ: **`Đang chờ gửi: 2 thao tác (offline)`** — app phản hồi tức thì dưới 100ms, số dư ví cập nhật ngay.

2. **Pha 2 — Chỉnh sửa song song trên Máy B (0:45 – 1:25):**
   - Bật **Chế độ máy bay** trên Máy B.
   - Mở đúng giao dịch `G0`, sửa **ghi chú** thành **`"Bún bò Huế"`** (không đụng số tiền `50.000đ`), bấm **Lưu**.
   - Chỉ ra lúc này 2 máy đang bất đồng dữ liệu khi mất mạng: Máy A giữ `(75.000đ, "Ăn sáng")` + `G1`, Máy B giữ `(50.000đ, "Bún bò Huế")`.

3. **Pha 3 — Kết nối lại & Hội tụ tất định (1:25 – 2:10):**
   - Tắt Chế độ máy bay trên **Máy A**, bấm **Đồng bộ ngay** (hoặc chờ trigger tự động): trạng thái chuyển sang **`Đã đồng bộ`**.
   - Tắt Chế độ máy bay trên **Máy B**, chờ / bấm **Đồng bộ ngay**.
   - So sánh trực tiếp màn hình 2 máy:
     - Giao dịch `G0` trên **cả Máy A và Máy B** cùng hội tụ thành **`75.000đ` — `"Bún bò Huế"`** (không bị bản sửa sau đè mất bản sửa trước!).
     - Giao dịch `G1 = 30.000đ ("Cà phê")` xuất hiện trên Máy B; **tổng số dư ví trên hai máy khớp nhau từng đồng**.

4. **Pha 4 — Khả năng chịu lỗi & Bảo mật (2:10 – 2:30, điểm cộng phỏng vấn):**
   - Cho thấy trên tab **Cài đặt**: nút **Xuất CSV** an toàn, bật **Khóa PIN 6 số + Che màn hình App Switcher** và thử đưa app ra màn hình đa nhiệm để thấy màn che nội dung.
   - Kết thúc bằng tóm tắt ngắn: _Per-field LWW + HLC, khóa hàng `FOR UPDATE` theo user, `processed_ops` idempotent, không lộ PII qua Sentry._
