# ADR-0003: Phân cấp danh mục tối đa 2 cấp, chính sách xóa và chuẩn hóa đọc đa thiết bị

- **Trạng thái:** Mục 1, Mục 2 & Mục 3: **Accepted** (chốt Mục 3 tại Cổng Giai đoạn 5 kèm thứ tự lọc lệch `type` trước phá chu trình & nén độ sâu)
- **Ngày:** 2026-12-05 (cập nhật 2026-12-07)
- **Người quyết định:** Tech Lead / Architect & Project Owner

## Bối cảnh

Mục A6 trong `docs/system-design.md` để mở hai phương án khi xóa danh mục đang có giao dịch (_"chuyển giao dịch sang Chưa phân loại hoặc từ chối"_), đồng thời truy vấn E4 ngầm định cây danh mục 2 cấp (`parent -> child`) nhưng chưa quy định ràng buộc khi tạo/sửa/xóa offline cũng như cách xử lý khi LWW cấp trường làm vỡ bất biến 2 cấp sau khi sync nhiều thiết bị.

## Các lựa chọn đã cân nhắc

1. **Từ chối xóa danh mục nếu còn giao dịch:** Gây trải nghiệm khó chịu và khó giải quyết tự động khi hai thiết bị offline vừa xóa danh mục vừa thêm giao dịch.
2. **Xóa mềm + chuyển giao dịch về "Chưa phân loại" + cây tối đa 2 cấp:** Tương thích offline-first ("xóa thắng") và giữ báo cáo E4/E6 đơn giản.

---

## Quyết định đã duyệt (Accepted — áp dụng từ Giai đoạn 1)

### 1. Độ sâu cây danh mục tối đa 2 cấp (`cha -> con`)

- Danh mục cấp 1 có `parent_id = null`.
- Danh mục cấp 2 có `parent_id` trỏ tới danh mục cấp 1 đang sống và phải **cùng `type`** (`income` hoặc `expense`) với danh mục cha.
- Không cho phép danh mục đã có `parent_id != null` trở thành cha của danh mục khác (chặn ở tầng domain & schema validation).

### 2. Chính sách khi xóa mềm (`deleted_at`) một danh mục

Thực hiện tất cả trong **cùng một transaction** qua `mutate()` / `mutateBatch()`:

- Giao dịch đang sống trỏ tới danh mục bị xóa chuyển `category_id = null` (`"Chưa phân loại"`), cập nhật `field_clock.category_id` và ghi outbox (đánh dấu `origin = "cascade"`).
- Nếu là danh mục cha, các danh mục con đang sống tách lên cấp 1 (`parent_id = null`), cập nhật `field_clock.parent_id` và ghi outbox (`origin = "cascade"`).
- Các ngân sách (`budgets`) đang sống gắn với danh mục bị xóa được đánh dấu xóa mềm (`deleted_at`, `origin = "cascade"`), vì `budgets.category_id` là `NOT NULL`.

---

## Quyết định bổ sung cho đồng bộ đa thiết bị (Accepted — áp dụng từ Giai đoạn 5)

### 3. Chuẩn hóa cây danh mục tại thời điểm đọc sau sync đa thiết bị (`resolveEffectiveCategoryParents`)

#### Bối cảnh vấn đề

Khi nhiều thiết bị offline sửa `parent_id` hoặc `type` đồng thời, hàm `mergeRecord` (LWW cấp từng bản ghi) có thể hội tụ về đồ thị tạm thời vi phạm bất biến 2 cấp:

- **Chu trình (`A <-> B` hoặc tự tham chiếu `A -> A`):** Thiết bị 1 đặt `A.parent_id = B`, Thiết bị 2 đặt `B.parent_id = A`.
- **Chuỗi độ sâu `> 2` (`A <- B <- C`):** Thiết bị 1 đặt `B.parent_id = A`, Thiết bị 2 offline đặt `C.parent_id = B`.
- **Lệch `type` hoặc cha đã xóa/thiếu:** Cha bị đổi `type` khác con, hoặc cha bị xóa mềm (`deleted_at != null`), hoặc trong quá trình `pull` phân trang, bản ghi con `C` đến ở trang 1 còn bản ghi cha `P` đến ở trang 2.

**Vì sao KHÔNG ghi đè trực tiếp `parent_id` trong DB ngay sau từng trang `pull` (và cũng không sửa ngầm ở server):**

1. Nếu sửa chữa ghi đè chạy sau mỗi trang `pull`, khi `C` đến trước `P` (ở trang sau), bước sửa sẽ thấy `P` chưa tồn tại và cắt nhầm `C.parent_id = null` vĩnh viễn.
2. Ghi đè `parent_id` trong SQLite mà không tăng `field_clock` sẽ khiến dữ liệu lưu trên thiết bị lệch vĩnh viễn với server (và khi server không sửa dữ liệu client gửi, mỗi lần đẩy/kéo tiếp theo sẽ xung đột ngầm).

#### Quyết định đã duyệt

- **Không ghi đè dữ liệu lưu:** Cả client (`applyPull`) lẫn server (`push`) giữ nguyên `parent_id` mà `mergeRecord` tạo ra. Thay vào đó, tầng đọc (`domain` / truy vấn E4 & E6) dùng hàm thuần tất định **`resolveEffectiveCategoryParents(categories)`** để suy ra `effective_parent_id` tại thời điểm đọc trên tập danh mục đang sống (`deleted_at IS NULL`).
- **Thứ tự áp dụng đơn nghĩa (`Tiền điều kiện → Bước 1: Lệch type → Bước 2: Chu trình → Bước 3: Độ sâu`):**
  - _Tiền điều kiện:_ Nếu `parent_id === null` hoặc `parent_id` trỏ tới danh mục không tồn tại trong tập đang sống (`deleted_at === null`), gán `effectiveParent(c) = null`.
  - _Bước 1 — Kiểm tra đồng nhất `type` ngay từ đầu:_ Với mọi nút $u$ có $p = \text{parent}(u) \ne \text{null}$, nếu $p.\text{type} \ne u.\text{type}$ thì đặt `effectiveParent(u) = null` **trước** khi phá chu trình hay nén độ sâu. _(Lý do: nếu nén độ sâu trước, chuỗi $u(\text{thu}) \to p(\text{thu}) \to r(\text{chi})$ sẽ nâng $u$ thẳng lên $r$, rồi bước kiểm tra `type` cắt $u \to r$ biến $u$ thành gốc, làm mất oan liên kết hợp lệ $u \to p$.)_
  - _Bước 2 — Phá chu trình trên đồ thị đồng nhất `type` (một quy tắc đơn nghĩa):_ Với mỗi chu trình có hướng $K = \{v_1, \dots, v_m\}$ ($m \ge 1$, gồm cả tự tham chiếu $v \to v$), chọn **duy nhất** nút $v_{\min} = \arg\min_{v \in K} v.\text{id}$ (so sánh chuỗi UUID theo thứ tự từ điển, tương ứng nút tạo sớm nhất với UUIDv7) và **cắt cạnh đi ra khỏi $v\_{\min}$ bằng cách đặt `effectiveParent(v_min) = null`**. (Ví dụ: $A \leftrightarrow B$ với $A.\text{id} < B.\text{id}$ → cạnh $A \to B$ bị cắt nên `effectiveParent(A) = null` và `effectiveParent(B) = A`, không có trường hợp mâu thuẫn).
  - _Bước 3 — Giới hạn độ sâu tối đa 2 cấp:_ Trên rừng không chu trình cùng `type` thu được sau Bước 2, mọi nút $u$ có `effectiveParent(u) = p !== null` mà `effectiveParent(p) !== null` được nâng thẳng về nút gốc cấp 1 $r$ trên đường đi từ $u$ (`effectiveParent(u) = r`).
- **Yêu cầu kiểm thử bắt buộc ở Cổng Giai đoạn 5 (Kịch bản #10):**
  1. **Tất định với mọi hoán vị thứ tự đầu vào** (property-based test bằng `fast-check`: xáo trộn mảng `categories` luôn cho cùng bản đồ `effective_parent_id`).
  2. **Lũy đẳng:** Áp dụng lại hàm lên kết quả đã gán `parent_id = effective_parent_id` cho kết quả giống hệt.
  3. **Dữ liệu đến thiếu thứ tự qua nhiều trang `pull` không làm mất quan hệ:** Trang 1 mới có con `C` (`parent_id = P`) → đọc tạm coi `effectiveParent(C) = null`; khi Trang 2 kéo về cha `P` → đọc lập tức khôi phục đúng `effectiveParent(C) = P` vì `parent_id` gốc chưa hề bị ghi đè.

## Đánh đổi

- Khi tồn tại chu trình hoặc chuỗi 3 cấp sau sync, giao diện và báo cáo E4/E6 tự chuẩn hóa an toàn mà không làm hỏng tính hội tụ của `mergeRecord`; người dùng có thể chủ động chỉnh sửa lại danh mục qua UI (lúc đó mới tạo mutation với HLC mới hợp lệ).
