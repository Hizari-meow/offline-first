# ADR-0007: Chính sách vòng đời ví (Lưu trữ thay vì Xóa) trước xung đột đa thiết bị

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-06
- **Người quyết định:** Tech Lead / Architect (đề xuất Phương án D) & Project Owner (duyệt 2026-12-06)

## Bối cảnh

Xét kịch bản đa thiết bị (Kịch bản #11 tại mục B8 của `docs/system-design.md`):

1. Hai thiết bị A và B đã đồng bộ ví `W` (chưa có giao dịch).
2. Máy A thao tác trên ví `W` trong khi máy B đang offline và tạo thêm giao dịch `TX` gắn với `W.id`.
3. Cả hai thiết bị đồng bộ qua server.

Nếu hệ thống cho phép xóa ví (`deleted_at`), `mergeRecord` dùng quy tắc **"xóa thắng" và tombstone là vĩnh viễn** sẽ làm phát sinh trạng thái mồ côi: ví `W` đã bị xóa (`deleted_at != null`) nhưng vẫn còn giao dịch `TX` sống trỏ tới `W`.

## Các lựa chọn đã cân nhắc

1. **Lựa chọn A — Cho xóa ví & tự động khôi phục (`W.deleted_at = null`) khi thấy `TX` mới:**
   - _Nhược điểm:_ Phá vỡ bất biến _"tombstone là vĩnh viễn"_ (`docs/system-design.md` mục A6) và làm `mergeRecord` mất tính giao hoán/kết hợp. **Loại.**
2. **Lựa chọn B — Cho xóa ví & xóa/ẩn dây chuyền `TX` theo ví đã xóa:**
   - _Nhược điểm:_ Làm mất ghi chép tiền thật người dùng vừa nhập ở máy B trong im lặng. **Loại.**
3. **Lựa chọn C — Giữ tombstone `W.deleted_at` + xử lý đặc biệt lúc đọc & cho chuyển ví:**
   - _Ưu điểm:_ Giữ nguyên toán học LWW của `mergeRecord` và bảo toàn `TX`.
   - _Nhược điểm:_ Vẫn tồn tại trạng thái lai _"ví đã xóa nhưng có giao dịch sống"_ — server phải mở ngoại lệ kiểm tra tham chiếu tới ví đã xóa mềm, và mobile phải làm thêm UI cảnh báo + luồng di chuyển giao dịch.
4. **Lựa chọn D — Ví KHÔNG có thao tác xóa, chỉ có Lưu trữ (`archived` là trường LWW đảo ngược được) (Khuyến nghị):**
   - _Ưu điểm:_
     - Triệt tiêu tận gốc trạng thái "ví đã xóa nhưng có giao dịch sống" mà **không cần bất kỳ ngoại lệ phức tạp nào** ở server hay màn hình cảnh báo mồ côi.
     - `wallets.archived` là một trường boolean bình thường trong `MERGEABLE_FIELDS.wallet` được bảo vệ bởi `field_clock` và có thể đảo ngược 2 chiều (`true <-> false`).
     - Khi máy A lưu trữ ví (`archived = true`) đồng thời máy B (offline) thêm giao dịch `TX` vào ví đó: sau khi hội tụ, `W.archived = true` vẫn giữ nguyên và `TX` hợp lệ 100% ở cả Postgres lẫn SQLite. Nếu người dùng muốn tiếp tục dùng ví `W`, chỉ cần bỏ lưu trữ (`archived = false`).
     - Ví tạo nhầm lúc mới dùng chỉ cần bấm **Lưu trữ** (có thể giữ mục "Ví đã lưu trữ" ẩn gọn dưới màn hình).
     - Ví đã lưu trữ nhưng còn số dư khác `0` **vẫn được tính vào tổng tài sản theo từng loại tiền tệ** và **vẫn hiển thị trong danh sách số dư ví** để tổng tài sản cá nhân không bị "biến mất" khi lưu trữ ví.
   - _Nhược điểm:_ Danh sách ví lưu trữ cũ vẫn nằm trong bảng `wallets` (không giải phóng vật lý); tuy nhiên số lượng ví cá nhân rất nhỏ (thường < 20 ví) nên chi phí lưu trữ không đáng kể.

## So sánh trực tiếp Phương án C vs Phương án D

| Tiêu chí                             | Phương án C (Cho xóa ví rỗng + tombstone)                | Phương án D (Chỉ Lưu trữ `archived`, không xóa ví)                                |
| ------------------------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Trạng thái mồ côi "ví xóa + TX sống" | Xảy ra ở Kịch bản #11, cần UI cảnh báo + luồng chuyển ví | **Không thể xảy ra về mặt cấu trúc**                                              |
| Khôi phục ví tạo/ẩn nhầm             | Không khôi phục được tombstone; phải tạo ví mới          | Đảo ngược ngay bằng `archived = false` (LWW theo HLC)                             |
| Ảnh hưởng tổng tài sản               | Phải tách mục cảnh báo đặc biệt cho ví đã xóa            | Ví `archived` có số dư `!= 0` vẫn hiện ở danh sách số dư và tính vào tổng tài sản |
| Độ phức tạp server & mobile          | Cao hơn (ngoại lệ xóa mềm + UI chuyển ví hàng loạt)      | Thấp nhất, nhất quán hoàn toàn với LWW theo trường                                |

## Quyết định (Đề xuất)

Khuyến nghị chọn **Lựa chọn D**. Nếu Project Owner chốt duyệt **Phương án D**, các thay đổi đi kèm sẽ là:

1. Gỡ hành động `deleteWallet` khỏi `apps/mobile/src/features/wallets/actions.ts` và UI liên quan (ví tạo nhầm dùng **Lưu trữ** `setWalletArchived(id, true)`).
2. Cập nhật truy vấn `listWalletBalances` / `summarizeBalancesByCurrency` (`apps/mobile/src/db/queries/balances.ts`) để ví đã lưu trữ (`archived = true`) có `balance_minor !== 0` luôn hiện trong danh sách số dư và luôn được cộng vào tổng tài sản.
3. Đổi Kịch bản #11 tại `docs/system-design.md` mục B8 thành: _"A lưu trữ ví (`archived = true`), B (offline) thêm giao dịch vào ví đó"_ và viết test kịch bản tương ứng ở Giai đoạn 5.

## Đánh đổi

- Chấp nhận không thể xóa vĩnh viễn một chiếc ví đã tạo nhầm (chỉ ẩn qua `archived = true`, ví `balance_minor === 0` có thể thu gọn trong mục "Ví đã lưu trữ"). Đổi lại loại bỏ hoàn toàn xung đột "xóa ví vs thêm giao dịch" trên nhiều thiết bị offline.
