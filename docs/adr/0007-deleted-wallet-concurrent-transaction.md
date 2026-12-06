# ADR-0007: Hành vi khi máy A xóa ví rỗng đồng thời máy B (offline) thêm giao dịch vào ví đó

- **Trạng thái:** Proposed
- **Ngày:** 2026-12-06
- **Người quyết định:** Tech Lead / Architect (chờ xác nhận từ Project Owner)

## Bối cảnh

Xét kịch bản đa thiết bị (Kịch bản #11 tại mục B8 của `docs/system-design.md`):

1. Cả hai thiết bị A và B đã đồng bộ ví `W` (hiện không có giao dịch nào).
2. Máy A xóa ví `W` (soft-delete: `W.deleted_at = T_a`) vì thấy ví rỗng.
3. Trong lúc mất mạng (chưa nhận thay đổi xóa `W`), máy B tạo giao dịch `TX` hợp lệ tại thời điểm đó với `TX.wallet_id = W.id` (hoặc `TX.to_wallet_id = W.id`).
4. Cả hai đồng bộ qua server.

Vì `mergeRecord` dùng nguyên tắc **"xóa thắng" và tombstone là vĩnh viễn** (`W.deleted_at` không tự biến mất), sau khi hội tụ mọi thiết bị đều thấy: `W.deleted_at != null` trong khi `TX.deleted_at === null` và `TX.wallet_id === W.id`. Nếu truy vấn và server không xử lý tình huống này, giao dịch tiền thật của người dùng ở máy B có thể bị kẹt vĩnh viễn ở server, bị ẩn khỏi danh sách, hoặc làm lệch tổng thu/chi.

## Các lựa chọn đã cân nhắc

1. **Lựa chọn A — Tự động khôi phục ví (`W.deleted_at = null`) khi thấy `TX` mới hơn `T_a`:**
   - _Ưu điểm:_ Ví sống lại, không có giao dịch "treo".
   - _Nhược điểm:_ Phá vỡ bất biến cốt lõi _"tombstone là vĩnh viễn"_ (`docs/system-design.md` mục A6) và phá tính giao hoán/kết hợp của `mergeRecord` thuần (vì trạng thái `wallets` lại phụ thuộc bảng `transactions`, dễ lệch hội tụ nếu `TX` đến trước `W` trong `pull` phân trang). **Loại.**

2. **Lựa chọn B — Từ chối hoặc xóa dây chuyền `TX` vì `W` đã bị xóa:**
   - _Ưu điểm:_ Dữ liệu luôn "sạch" theo nghĩa mọi giao dịch sống đều trỏ vào ví sống.
   - _Nhược điểm:_ Làm mất tiền / mất ghi chép chi tiêu thật mà người dùng đã nhập ở máy B trong im lặng — vi phạm nguyên tắc ưu tiên bảo toàn dữ liệu người dùng. **Loại.**

3. **Lựa chọn C — Giữ nguyên tombstone `W.deleted_at`, cho phép đồng bộ qua server, và hiển thị cảnh báo tường minh lúc đọc (Khuyến nghị):**
   - _Ưu điểm:_ Bảo toàn tính thuần & hội tụ của `mergeRecord`; không mất giao dịch của máy B; người dùng tự quyết định chuyển giao dịch sang ví khác hoặc lưu trữ gọn.
   - _Nhược điểm:_ Cần xử lý ở cả tầng server (`push` Giai đoạn 3–4) lẫn truy vấn đọc ở mobile (Giai đoạn 4–5).

## Quyết định (Đề xuất)

Chọn **Lựa chọn C** với 4 quy tắc cụ thể:

1. **Ở server khi `push` (Giai đoạn 3–4):**
   - Vì mọi bản ghi đều **xóa mềm** (`deleted_at`), hàng `W` vẫn tồn tại trong bảng PostgreSQL `wallets`, nên khóa ngoại `transactions.wallet_id REFERENCES wallets(id)` vẫn hợp lệ.
   - Hàm kiểm tra quyền sở hữu tham chiếu (`assertReferencesBelongToUser`) chỉ kiểm tra `wallets.id = wallet_id AND wallets.user_id = authUserId` — **KHÔNG** kèm điều kiện `deleted_at IS NULL`, để giao dịch tạo offline ở máy B không bị từ chối vĩnh viễn.
2. **Không tự khôi phục `W.deleted_at`:** Giữ nguyên `W.deleted_at` để `mergeRecord` tiếp tục giao hoán, kết hợp, lũy đẳng trên mọi thứ tự đồng bộ.
3. **Hiển thị trong giao dịch & thống kê (`E2`–`E8`):**
   - `listTransactionsPage` (`LEFT JOIN` / `JOIN` theo `id`, không lọc `w.deleted_at IS NULL`) vẫn hiển thị `TX` đầy đủ với nhãn ví `${w.name} (Đã xóa)`.
   - Các truy vấn thống kê thu/chi (`E2`–`E8`) vẫn tính `TX` bình thường vì đó là dòng tiền thật đã xảy ra.
4. **Hiển thị ở màn Số dư ví (`E1` `listWalletBalances`) & hướng xử lý cho người dùng:**
   - Mở rộng điều kiện đọc số dư ví thành: `w.deleted_at IS NULL OR EXISTS (SELECT 1 FROM transactions t WHERE t.deleted_at IS NULL AND (t.wallet_id = w.id OR t.to_wallet_id = w.id))`, kèm cờ dẫn xuất `is_deleted_with_tx: boolean`.
   - Giao diện đặt các ví này trong khu vực cảnh báo **"Ví đã xóa nhưng có giao dịch phát sinh"** với 2 nút hành động cho người dùng:
     - _Chuyển giao dịch sang ví khác_ (cập nhật `wallet_id` / `to_wallet_id` qua `mutateBatch` như chỉnh sửa giao dịch bình thường).
     - Hoặc _Tạo ví mới cùng tên_ (sinh ID UUIDv7 mới, rồi chuyển các `TX` sang ví mới; **không** gỡ `deleted_at` của ví cũ).

## Đánh đổi

- Chấp nhận trạng thái chuyển tiếp "ví đã xóa nhưng vẫn hiện trong mục cảnh báo" cho tới khi người dùng di chuyển hoặc xóa giao dịch `TX`. Đổi lại: **0 mất dữ liệu**, **0 vòng lặp lỗi push**, và **100% giữ nguyên toán học của `mergeRecord`**.
- Cần bổ sung Kịch bản #11 vào bộ test đa thiết bị ở Giai đoạn 5 (lúc chạy `FakeServer` + `queries`) để xác minh.
