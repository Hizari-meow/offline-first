# ADR-0008: Chính sách bỏ qua bản ghi lệch HLC > 24 giờ trong `applyPull`

- **Trạng thái:** Proposed
- **Ngày:** 2026-12-06
- **Người quyết định:** Tech Lead / Architect (chờ xác nhận từ Project Owner)

## Bối cảnh

`HybridLogicalClock.receive(remote)` (`packages/sync-core/src/hlc.ts`) ném lỗi `HLC_DRIFT` khi timestamp từ xa vượt quá giờ vật lý hiện tại của thiết bị nhận hơn `MAX_DRIFT_MS` (24 giờ).

Ở chiều đẩy lên (`push`), server chặn bằng `assertClocksSane(record, serverNow)` và từ chối riêng `op` đó với `status: "rejected"`. Tuy nhiên ở chiều kéo về (`pull`), một bản ghi hợp lệ trên server vẫn có thể gây `HLC_DRIFT` ở client khi:

- Đồng hồ vật lý của máy nhận đang bị chỉnh chậm hơn thực tế > 24 giờ (lỗi phổ biến trên thiết bị di động).
- Hoặc dữ liệu cũ / dữ liệu lệch chuẩn từ server lọt vào trang pull.

Nếu `applyPull()` để `clock.receive()` ném lỗi ra ngoài `withExclusiveTransactionAsync`, toàn bộ trang `pull` bị rollback và mọi lần sync tiếp theo sẽ lặp lại chính trang đó mãi mãi (**kẹt sync toàn app**).

## Các lựa chọn đã cân nhắc

1. **Lựa chọn A — Để `applyPull()` ném lỗi và dừng đồng bộ cho đến khi user sửa giờ máy:**
   - _Ưu điểm:_ Không bao giờ bỏ qua bản ghi nào.
   - _Nhược điểm:_ Một bản ghi lệch duy nhất làm nghẽn cả trang gồm hàng trăm bản ghi khác; ngay cả thiết bị chỉ muốn nhận các bản ghi hợp lệ còn lại cũng bị kẹt hoàn toàn. **Loại.**

2. **Lựa chọn B — Bỏ qua bản ghi có HLC lệch > 24 giờ, ghi log cảnh báo và tiếp tục áp dụng phần còn lại của trang (Khuyến nghị):**
   - _Ưu điểm:_ Một bản ghi lệch không làm hỏng toàn bộ vòng đồng bộ; người dùng vẫn dùng và đồng bộ được dữ liệu bình thường.
   - _Nhược điểm:_ Bản ghi bị bỏ qua sẽ nằm sau `nextCursor` vừa lưu; nếu nguyên nhân là do đồng hồ máy nhận bị sai, sau khi chỉnh đúng giờ thì `pull` tăng dần thông thường sẽ không tự kéo lại bản ghi cũ đó nếu không có bước đồng bộ lại.

## Quyết định (Đề xuất)

Chọn **Lựa chọn B** với 3 ràng buộc triển khai:

1. **Hàm thuần nguyên tử trong `sync-core` (`tryReceiveRecordClocks`):**
   - Một bản ghi có nhiều trường trong `field_clock`. Phải kiểm tra / tiếp nhận toàn bộ HLC trong `record.field_clock` theo cơ chế **"tất cả hoặc không gì cả"** (tính toán trên bản nháp hoặc kiểm tra `HLC_DRIFT` cho toàn bộ trường trước khi chốt `wall/counter` mới của `HybridLogicalClock`).
   - Nếu có ít nhất 1 trường lệch `> MAX_DRIFT_MS`: **giữ nguyên trạng thái đồng hồ như trước bản ghi đó**, gọi callback `onDrift` để caller ghi log (`console.warn` / Sentry), và trả `false` để `applyPull()` bỏ qua bản ghi (`continue`) mà không làm hỏng trạng thái HLC.
2. **Tiến `cursor` để không lặp vô hạn:**
   - `applyPull()` vẫn cập nhật `cursor = nextCursor` và `hlc = clock.snapshot()` cho các bản ghi hợp lệ đã áp dụng trong trang.
3. **Cơ chế tự phục hồi hiển thị cho người dùng (triển khai ở Giai đoạn 4):**
   - Khi có ít nhất 1 bản ghi bị bỏ qua do `HLC_DRIFT`, lưu dấu hiệu đếm/cờ `skipped_drift_count` trong `sync_state`.
   - Giao diện Settings / Sync Banner thông báo rõ: _"Đồng hồ thiết bị có thể đang lệch — một số bản ghi đã bị tạm bỏ qua. Hãy kiểm tra giờ hệ thống rồi bấm 'Đồng bộ lại toàn bộ'"_ (nút `FULL_RESYNC` đặt `cursor = 0` để kéo lại sạch bản ghi đã bỏ qua).

## Đánh đổi

- Chấp nhận tạm thời thiếu bản ghi bị lệch trên thiết bị sai giờ cho đến khi người dùng chỉnh giờ đúng và chạy `FULL_RESYNC`, đổi lấy tính ổn định tuyệt đối: **vòng lặp sync không bao giờ bị kẹt cứng bởi 1 bản ghi lệch HLC**.
