# ADR-0014: Ngưỡng cảnh báo ngân sách bằng số nguyên & Trần số tiền an toàn

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-07
- **Người quyết định:** Project Owner (chốt Phương án A tại đầu Giai đoạn 6)

## Bối cảnh

Kiểm tra tài liệu `docs/system-design.md` phát hiện mâu thuẫn tại biên 100% hạn mức:

- Mục **E6** viết `WHEN COALESCE(SUM(t.amount_minor), 0) >= b.limit_minor THEN 'over'` (tức tiêu đúng bằng hạn mức đã bị gắn nhãn `over`) và dùng số thực `0.8 * b.limit_minor`.
- Ngược lại, mục **F1** (`cảnh báo 80% / vượt 100%`), yêu cầu Giai đoạn 6, và UI `budgets.tsx` (`remaining_minor < 0` mới hiện `"Vượt X"`) đều định nghĩa chỉ khi **vượt quá 100%** mới là `over`.

Ngoài ra, nếu giữ trần Zod ở `Number.MAX_SAFE_INTEGER` ($9 \times 10^{15}$), phép nhân số nguyên `spent * 5`, `limit * 4` hay `spent * 1000` (tính phần trăm) có nguy cơ tràn số nguyên an toàn của JavaScript.

## Quyết định (Accepted)

1. **Ba trạng thái ngưỡng hoàn toàn bằng số nguyên (cấm số thực `0.8 * limit`):**
   - `ok`: `spent * 5 < limit * 4` (dưới 80%)
   - `warning`: `spent * 5 >= limit * 4 && spent <= limit` (từ đúng 80% đến đúng bằng 100% giới hạn)
   - `over`: `spent > limit` (vượt 100%; UI chỉ hiện `"Vượt X"` khi `remaining_minor < 0`)
2. **Độc lập với phần trăm làm tròn hiển thị:** Trạng thái `ok | warning | over` luôn tính từ cặp số nguyên `(spent, limit)` gốc, không bao giờ suy ra từ `percent_used` đã làm tròn (ví dụ `9.996 / 10.000 = 99.96%` làm tròn hiển thị `100%` nhưng vẫn là `warning`, không phải `over`).
3. **Nhãn giao diện tại `remaining_minor === 0`:** Hiển thị `"Đã dùng hết"` thuần ở tầng trình bày suy ra từ `remaining_minor === 0`, **không** thêm trạng thái thứ 4 vào dữ liệu hay truy vấn.
4. **Trần `MAX_MONEY_MINOR = 1_000_000_000_000` ($10^{12}$):** Áp dụng thống nhất trong Zod schema (`packages/sync-core/src/schemas.ts`) và `assertAmountMinor` (`apps/mobile/src/domain/money.ts`) để `limit * 4`, `spent * 5` và `spent * 1000` luôn nhỏ hơn `Number.MAX_SAFE_INTEGER` ($\approx 9 \times 10^{15}$).
5. **Đồng bộ tài liệu nguồn:** Cập nhật đồng bộ SQL `CASE` tại mục **E6** trong `docs/system-design.md` khớp hoàn toàn với quy tắc trên.

## Đánh đổi

- Giới hạn giao dịch / hạn mức tối đa $10^{12}$ minor units (tương đương 1.000 tỷ VND hoặc 10 tỷ USD) là dư sức cho tài chính cá nhân và loại bỏ hoàn toàn rủi ro mất độ chính xác hay tràn safe integer ở cả tầng sync lẫn thống kê.
