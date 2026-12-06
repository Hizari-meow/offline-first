# ADR-0008: Chính sách khi gặp bản ghi lệch HLC > 24 giờ trong `applyPull`

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-06
- **Người quyết định:** Tech Lead / Architect, Mobile Engineer (đề xuất) & Project Owner (duyệt & bổ sung 2026-12-06)

## Bối cảnh

`HybridLogicalClock.receive(remote)` (`packages/sync-core/src/hlc.ts`) ném lỗi `HLC_DRIFT` khi timestamp từ xa vượt quá giờ vật lý hiện tại của thiết bị nhận hơn `MAX_DRIFT_MS` (24 giờ).

Ở chiều đẩy lên (`push`), server chặn bằng `assertClocksSane(record, serverNow)` và từ chối riêng `op` đó với `status: "rejected"`. Tuy nhiên ở chiều kéo về (`pull`), một bản ghi hợp lệ trên server vẫn có thể gây `HLC_DRIFT` ở client khi đồng hồ vật lý của máy nhận đang bị chỉnh chậm hơn thực tế > 24 giờ. Nếu `applyPull()` ném lỗi ra ngoài transaction thì cả trang bị rollback và sync bị kẹt vĩnh viễn; ngược lại nếu bỏ qua bản ghi lệch mà vẫn cho máy chậm giờ tiếp tục `push`, các thao tác mới trên máy sai giờ sẽ mang HLC cũ nên bị server ghi đè/thua LWW trong im lặng.

## Các lựa chọn đã cân nhắc

1. **Lựa chọn A — Để `applyPull()` ném lỗi và kẹt sync hoàn toàn:**
   - _Nhược điểm:_ Một bản ghi lệch làm nghẽn toàn bộ các bản ghi hợp lệ còn lại. **Loại.**
2. **Lựa chọn B — Chỉ bỏ qua bản ghi lệch & tiến `cursor`, vẫn cho `push` bình thường:**
   - _Nhược điểm:_ Máy đang chạy đồng hồ chậm vẫn tạo dữ liệu với HLC cũ hơn server, dẫn đến thua LWW trong im lặng khi đẩy lên; bản ghi bị nhảy qua chỉ kéo lại được khi user bấm `FULL_RESYNC` thủ công. **Chưa đủ an toàn.**
3. **Lựa chọn C — Bỏ qua bản ghi lệch, bật cờ bền tạm dừng `push`, lưu `skipped_from_version` để tự lùi khi đồng hồ ổn định (Chọn phương án này):**
   - Khắc phục triệt để cả tình trạng kẹt `pull`, lỗi thua LWW âm thầm trên máy chậm giờ, lẫn việc tự đồng bộ bù mà không cần thao tác tay.

## Quyết định

1. **Hàm thuần nguyên tử trong `sync-core` (`tryReceiveRecordClocks`):**
   - Kiểm tra và tiếp nhận toàn bộ `record.field_clock` trên đồng hồ bản nháp (`clock.clone()`).
   - Nếu có ít nhất 1 trường lệch `> MAX_DRIFT_MS`: giữ nguyên `wall/counter` của đồng hồ chính, gọi `onDrift` để log cảnh báo, và bỏ qua bản ghi đó; các bản ghi hợp lệ khác trong trang vẫn được áp dụng bình thường.
2. **Cờ bền & TẠM DỪNG chiều `push` khi lệch đồng hồ (giữ nguyên `outbox`):**
   - Khi có bản ghi bị bỏ qua do `HLC_DRIFT`, ghi bền vào `sync_state`:
     - `clock_drift_active = '1'`
     - `drift_max_remote_wall = <max wall_ms của các HLC bị bỏ qua>` (chỉ cập nhật tăng lên).
   - Khi `clock_drift_active === '1'`: **TẠM DỪNG hoàn toàn chiều `push`**, **giữ nguyên toàn bộ hàng trong `outbox`** (chỉ chạy chiều `pull`).
   - Lý do: máy đang sai giờ vẫn tạo dữ liệu mới với HLC cũ hơn HLC đã có trên server, dẫn đến thua LWW và bị ghi đè trong im lặng nếu cho `push`.
   - Cờ tự động gỡ khi giờ máy bình thường trở lại (`Number(drift_max_remote_wall) - now() <= MAX_DRIFT_MS`): trước khi chạy sync, hàm kiểm tra đối chiếu đồng hồ tự xóa `clock_drift_active` & `drift_max_remote_wall` và mở lại `push`.
3. **Lưu `skipped_from_version` để tự kéo lại khi đồng hồ ổn định:**
   - Khi bỏ qua bản ghi có `server_version = V`, lưu vào `sync_state`:
     `skipped_from_version = String(Math.min(existingSkippedFrom ?? Number.MAX_SAFE_INTEGER, V))`.
   - `applyPull` vẫn tiến `cursor = nextCursor` qua trang hiện tại để tránh lặp vô hạn trong lúc máy còn sai giờ.
   - Ngay thời điểm cờ `clock_drift_active` tự gỡ (đồng hồ hết lệch), lùi `cursor = String(Math.min(currentCursor, Math.max(0, skippedFromVersion - 1)))` và xóa `skipped_from_version` trong cùng 1 SQLite transaction, để lần `pull` ngay sau đó tự động kéo lại từ đúng bản ghi bị bỏ qua nhỏ nhất.
4. **`FULL_RESYNC` không xóa `outbox`:**
   - Thao tác `FULL_RESYNC` **chỉ đặt `sync_state.cursor = '0'`** (và xóa `skipped_from_version`).
   - **TUYỆT ĐỐI KHÔNG xóa `outbox`** và không xóa dữ liệu local đang chờ đẩy, bảo đảm không mất bất kỳ thay đổi offline nào của người dùng.

## Đánh đổi

- Trong thời gian đồng hồ thiết bị bị chỉnh chậm > 24 giờ, thay đổi mới ở thiết bị đó nằm an toàn trong `outbox` (chưa lên các thiết bị khác) thay vì đẩy lên để rồi bị ghi đè âm thầm; ngay khi người dùng chỉnh lại giờ đúng, `pull` tự lùi từ `skipped_from_version` và `push` tự chạy lại không cần can thiệp thủ công.
