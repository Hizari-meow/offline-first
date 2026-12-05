# ADR-0003: Phân cấp danh mục tối đa 2 cấp và chính sách xóa danh mục

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-05
- **Người quyết định:** Tech Lead / Architect & Project Owner

## Bối cảnh

Mục A6 trong `docs/system-design.md` để mở hai phương án khi xóa danh mục đang có giao dịch (*"chuyển giao dịch sang Chưa phân loại hoặc từ chối"*), đồng thời truy vấn E4 ngầm định cây danh mục 2 cấp (`parent -> child`) nhưng chưa quy định ràng buộc chặt chẽ khi tạo/sửa/xóa danh mục offline.

## Các lựa chọn đã cân nhắc

1. **Từ chối xóa danh mục nếu còn giao dịch:** Gây trải nghiệm khó chịu khi người dùng muốn dọn danh mục cũ; ngoài ra khi sync hai thiết bị offline (A xóa danh mục, B thêm giao dịch vào danh mục đó), từ chối xóa sẽ gây xung đột khó giải quyết tự động.
2. **Cho phép xóa mềm danh mục và chuyển giao dịch về "Chưa phân loại" (`category_id = null`) + giới hạn cây tối đa 2 cấp:** Tương thích tốt với nguyên tắc offline-first ("xóa thắng") và đơn giản hóa báo cáo E4/E6.

## Quyết định

1. **Độ sâu cây danh mục tối đa 2 cấp (`cha -> con`):**
   - Danh mục cấp 1 có `parent_id = null`.
   - Danh mục cấp 2 có `parent_id` trỏ tới danh mục cấp 1 đang sống và phải **cùng `type`** (`income` hoặc `expense`) với danh mục cha.
   - Không cho phép danh mục đã có `parent_id != null` trở thành cha của danh mục khác (từ chối ở tầng domain & schema validation).
2. **Chính sách khi xóa mềm (`deleted_at`) một danh mục** (thực hiện tất cả trong **cùng một transaction** qua `mutate()`):
   - Mọi giao dịch đang sống trỏ tới danh mục bị xóa được cập nhật `category_id = null` (hiển thị là `"Chưa phân loại"`), đóng dấu `field_clock.category_id` mới và ghi outbox.
   - Nếu danh mục bị xóa là danh mục cha, mọi danh mục con đang sống được tách lên cấp 1 (`parent_id = null`), đóng dấu `field_clock.parent_id` mới và ghi outbox.
   - Mọi ngân sách (`budgets`) đang sống gắn với danh mục bị xóa được đánh dấu xóa mềm (`deleted_at`), vì `budgets.category_id` là `NOT NULL`.

## Đánh đổi

- Nếu một thiết bị khác đang offline tiếp tục tạo giao dịch mới gán vào danh mục vừa bị xóa ở thiết bị kia, giao dịch đó vẫn có thể sync lên server với `category_id` đã bị xóa mềm. Truy vấn đọc ở client (như E4) dùng `LEFT JOIN categories` và vẫn hiển thị an toàn (hoặc gộp vào nhóm `"Chưa phân loại"` khi `c.id IS NULL OR c.deleted_at IS NOT NULL`), kèm truy vấn kiểm tra sức khỏe khi cần.
