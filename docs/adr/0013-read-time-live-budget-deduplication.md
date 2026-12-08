# ADR-0013: Khử trùng ngân sách đồng thời `(category_id, period)` tại thời điểm đọc (`resolveEffectiveLiveBudgets`)

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-07
- **Người quyết định:** Project Owner (duyệt tại Cổng Giai đoạn 6) & Tech Lead / Architect

## Bối cảnh

Theo thiết kế ban đầu (`docs/system-design.md` mục A6 & D3), cả PostgreSQL lẫn SQLite đều đặt partial unique index `budgets_unique_live ON budgets(category_id, period) WHERE deleted_at IS NULL` để ngăn có hai ngân sách đang sống cho cùng `(category_id, period)`.

Tuy nhiên, khi hai hoặc ba thiết bị offline độc lập tạo ngân sách khác UUID (`B1`, `B2`, `B3`) cho cùng `(category_id, period)` dưới điều kiện rớt mạng/sai giờ ngẫu nhiên, **Model-Based Chaos/Fuzz Testing** (`FUZZ_SEED=201293` và `FUZZ_SEED=185403`) đã chứng minh việc ép ràng buộc duy nhất ở tầng lưu trữ/sync làm vỡ tính hội tụ:

1. **`FUZZ_SEED=201293` (Bịa `updated_at` cục bộ):** Khi `applyPullBatch` soft-delete bản ghi thua cục bộ bằng một timestamp tổng hợp (`conflictIso`) để tránh lỗi `SQLITE_CONSTRAINT_UNIQUE`, rồi server lại soft-delete bản ghi đó do đụng một bản ghi thứ 3 ở mốc sớm hơn, hàm `mergeRecord` (`updated_at = max(...)`) khiến client giữ mãi `updated_at` mới hơn server.
2. **`FUZZ_SEED=185403` (Sentinel `"9999-..."` trong cột đồng bộ `deleted_at`):** Ngay cả khi dùng mốc tạm `"9999-12-31T23:59:59.999Z"` chỉ ở SQLite cục bộ, ta vẫn đang **nhét trạng thái ẩn cục bộ vào cột dữ liệu đồng bộ `deleted_at`**. Nếu chuỗi `9999-...` vô tình lọt vào `outbox`/payload push, Zod `datetime()` chấp nhận hợp lệ và server sẽ ghi tombstone năm 9999 xóa vĩnh viễn ngân sách trên mọi thiết bị.

## Các lựa chọn đã cân nhắc

1. **Lựa chọn A — Giữ `budgets_unique_live` + sentinel `"9999-..."` + chặn Zod:**
   - _Nhược điểm:_ Vẫn phải duy trì cơ chế dọn/ẩn trạng thái cục bộ nằm lẫn trong bảng dữ liệu sync (`restoreSuppressedBudgetIfFree`), phụ thuộc ngầm vào nhiều nhánh xử lý chéo giữa `records.ts`, `sync-state.ts`, `mutate.ts` và `SyncService.push`.
2. **Lựa chọn B — Áp dụng cùng nguyên tắc `ADR-0003` Mục 3: Khử trùng tại thời điểm đọc (`resolveEffectiveLiveBudgets`) (Khuyến nghị):**
   - _Cơ chế:_ Bỏ partial unique index `budgets_unique_live` ở cả SQLite (`SCHEMA_V2`) và PostgreSQL (giữ index không unique `(category_id, period) WHERE deleted_at IS NULL` để query nhanh). Hàm `mergeRecord("budget", ...)` trở nên thuần khiết 100%, không bao giờ tự ý sửa/ghi đè `deleted_at` hay `updated_at` của bản ghi khác.
   - Khi tầng đọc (`listBudgetProgress`) truy xuất các ngân sách đang sống, hàm thuần tất định **`resolveEffectiveLiveBudgets(budgets)`** gom theo `(category_id, period)` và chỉ giữ bản ghi có `id` nhỏ nhất theo thứ tự từ điển (ẩn các bản ghi trùng còn lại).
   - Khi người dùng bấm **Sửa** từ UI (`findLiveBudgetByCategoryPeriod`), app sửa đúng bản ghi thắng (`ORDER BY id ASC LIMIT 1`). Khi người dùng bấm **Xóa** (`deleteBudget`), `mutateBatch` đánh dấu xóa mềm **tất cả** các bản ghi đang sống cùng `(category_id, period)` để bản ghi từng bị ẩn không tự "trồi lên" thay thế.

## Quyết định (Accepted)

Chọn **Lựa chọn B**:

1. Gỡ bỏ hoàn toàn sentinel `"9999-12-31T23:59:59.999Z"` và mọi bước sửa/ghi đè bản ghi ngân sách chéo nhau trong `applyPullBatch` (`apps/mobile/src/sync/sync-state.ts`) và `SyncService.push` (`apps/api/src/sync/sync.service.ts`).
2. Hạ ràng buộc `budgets_unique_live` xuống index tìm kiếm thường ở SQLite (`SCHEMA_V2`) và PostgreSQL (migration `20261207000000_drop_budgets_unique_live`).
3. Cài đặt **`resolveEffectiveLiveBudgets`** trong `packages/sync-core/src/budgets.ts`, kiểm chứng tính bất biến hoán vị và lũy đẳng bằng property-based test (`fast-check`), và giữ cố định `FUZZ_SEED=201293` + `FUZZ_SEED=185403` trong bộ test hồi quy.

## Đánh đổi & Ghi chú vận hành

- Trong bảng `budgets` trên đĩa có thể tạm thời tồn tại > 1 dòng `deleted_at IS NULL` cho cùng `(category_id, period)` khi hai máy tạo song song khi offline. Đổi lại, giao thức đồng bộ **không còn bất kỳ trạng thái ngầm cục bộ hay ghi đè phi giao hoán nào** trong dữ liệu sync, bảo đảm mọi máy và server luôn hội tụ chính xác về cùng một trạng thái byte-for-byte.
- **Ghi chú (a) — Hành vi ở biên (chấp nhận có chủ đích):** Nếu người dùng sửa hạn mức trên ngân sách đang hiển thị (`id` nhỏ nhất cục bộ tại thời điểm đó), sau đó một bản ghi ngân sách sống trùng `(category_id, period)` có `id` nhỏ hơn theo từ điển được sync từ thiết bị khác tới, tầng đọc `resolveEffectiveLiveBudgets` sẽ chuyển sang hiển thị bản ghi có `id` nhỏ hơn nên chỉnh sửa trước đó trông như "biến mất" (bản ghi kia vẫn tồn tại trong DB; nếu người dùng xóa ngân sách trên UI, `deleteBudget` sẽ xóa mềm toàn bộ bản ghi sống trùng `(category_id, period)`). Đánh đổi này được chấp nhận chính thức để tránh tombstone giả.
- **Ghi chú (b) — Kỷ luật migration PostgreSQL từ lần deploy đầu tiên:** Kể từ lần deploy production đầu tiên, mọi migration PostgreSQL **CHỈ THÊM MỚI (append-only)** bằng migration mới, tuyệt đối không chỉnh sửa file migration đã chạy.
