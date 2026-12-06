# Sổ nợ kiểm chứng (Verification Debt)

Tài liệu này ghi nhận các khoảng trống giữa môi trường kiểm thử tự động hiện tại và thiết bị thật, **bắt buộc phải trả trước Cổng Giai đoạn 4** (khi kết nối luồng đồng bộ thật giữa mobile và backend).

---

## 1. Các khoản nợ hiện có

| ID        | Khoản nợ                                                                                                                                                                         | Trạng thái                  | Hạn trả                    | Cách trả                                                                                                                                                                      |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **VD-01** | Giao diện mobile (`apps/mobile/app/**`) chưa chạy tương tác thật trên iOS Simulator / Android Emulator (mới kiểm chứng bằng Jest + bundle thật qua `expo export --platform ios`) | Chờ CI (`mobile-e2e-smoke`) | Trước **Cổng Giai đoạn 4** | Đã thêm job `mobile-e2e-smoke` trong `.github/workflows/ci.yml` + flow `apps/mobile/.maestro/offline-smoke.yaml` chạy trên Android Emulator (KVM); chờ xác nhận CI xanh       |
| **VD-02** | Toàn bộ test SQLite ở Giai đoạn 1 chạy trên `node:sqlite` (Node 24, `:memory:`), chưa chạy trên `expo-sqlite` native trên iOS/Android                                            | Chờ CI (`mobile-e2e-smoke`) | Trước **Cổng Giai đoạn 4** | Flow Maestro chạy bản APK release (`expo-sqlite` thật trên Android): thêm giao dịch offline, `stopApp` + `launchApp(clearState: false)` xác minh dữ liệu và `outbox` bền vững |

---

## 2. Phân tích khoảng trống giữa `node:sqlite` và `expo-sqlite`

### 2.1. Lớp adapter nối hai API

- **Hợp đồng chung (`apps/mobile/src/db/types.ts`):** Toàn bộ tầng query (`src/db/queries/*`), migration (`src/db/migrations.ts`), `mutateBatch` (`src/sync/mutate.ts`) và runtime (`src/sync/runtime.ts`) chỉ phụ thuộc vào hai interface tối giản `DbExecutor` (`runAsync`, `getFirstAsync`, `getAllAsync`, `execAsync`) và `DbClient` (mở rộng `withExclusiveTransactionAsync`).
- **Triển khai production (`apps/mobile/src/db/client.ts`):** Gọi `SQLite.openDatabaseSync("expense.db", { enableChangeListener: true })` từ `expo-sqlite` (~58.0.18), chuyển đổi kiểu sang `DbClient`, đồng thời nối `SQLite.addDatabaseChangeListener` với `emitDbChanges` (`src/db/events.ts`).
- **Triển khai test (`apps/mobile/__tests__/helpers/in-memory-sqlite.ts`):** `createInMemoryDb()` mở `new DatabaseSync(":memory:")` của `node:sqlite` qua `node-sqlite-loader.cjs`, bọc các hàm đồng bộ `.prepare(...).run/get/all()` và `.exec()` thành `Promise`, và tự mô phỏng `withExclusiveTransactionAsync` bằng `BEGIN IMMEDIATE ... COMMIT/ROLLBACK`.

### 2.2. Những khác biệt mà adapter đang che giấu

1. **Ngữ nghĩa transaction độc quyền và nguy cơ `database is locked`:**
   - Ở `expo-sqlite`, `withExclusiveTransactionAsync(async (txn) => ...)` mở kết nối/phiên giao dịch riêng biệt (`Transaction`). Nếu bất kỳ hàm nào bên trong callback vô tình dùng biến `db` gốc thay vì `txn` truyền vào, hoặc có một truy vấn ghi khác chạy song song ngoài `withExclusiveTransactionAsync`, SQLite native sẽ ném `database is locked` hoặc kẹt deadlock.
   - Ở `createInMemoryDb()`, mọi lệnh chạy đồng bộ trên một kết nối `:memory:` duy nhất kèm biến đếm `txDepth` (cho phép gọi lồng `withExclusiveTransactionAsync` không lỗi và dùng chung `execAdapter`). Vì vậy test hiện tại **không bắt được lỗi dùng nhầm handle `db` thay vì `txn` hay xung đột ghi đồng thời**.
2. **Kiểu trả về, object prototype và cơ chế bắn sự kiện thay đổi bảng:**
   - `node:sqlite` (thực đo trên môi trường hiện tại) trả về `[Object: null prototype]` cho `.get()`/`.all()` (không có `Object.prototype` như `.hasOwnProperty`), và `.run()` trả `{ changes: number | bigint, lastInsertRowid: number | bigint }`. Trong khi đó `expo-sqlite` trả về plain JS object và `SQLiteRunResult { changes: number, lastInsertRowId: number }` (khác cả kiểu số lớn lẫn chữ hoa `Rowid` vs `RowId`). (Adapter hiện gõ `runAsync(): Promise<unknown>`, nên code nghiệp vụ chưa dựa vào `lastInsertRowId`, nhưng cần giữ kỷ luật đó.)
   - `SQLite.addDatabaseChangeListener` chỉ tồn tại ở tầng native C/JSI của `expo-sqlite` trên iOS/Android. Trong test Giai đoạn 1, UI reactive hoạt động được là nhờ `mutateBatch()` chủ động gọi `emitDbChanges()` sau commit; nhưng ở Giai đoạn 4 khi `applyPull()` ghi SQLite bằng câu lệnh riêng, **bắt buộc phải test thật trên `expo-sqlite` (hoặc đảm bảo `applyPull()` cũng phát sự kiện thống nhất)** để UI tự cập nhật khi sync về.
3. **Phiên bản SQLite và hành vi lưu trữ file thật:**
   - Node 24 đóng gói SQLite `3.53.0` chạy trên RAM (`:memory:`), hỗ trợ các cú pháp SQL mới và không có độ trễ I/O đĩa.
   - `expo-sqlite` trên iOS/Android đóng gói bản SQLite C riêng theo Expo SDK / hệ điều hành và lưu vào file Flash với journal / WAL, chịu tác động của khóa file khi app xuống nền (`background`) hoặc bị OS kill giữa chừng.

---

## 3. Đề xuất tự động hóa smoke test trên Emulator trong CI (Cổng Giai đoạn 4)

### 3.1. Kiến trúc job CI (`mobile-e2e-smoke`)

Thêm một job trong `.github/workflows/ci.yml` (chạy trên `ubuntu-latest` vì runner Linux của GitHub Actions có sẵn phần cứng ảo hóa **KVM `/dev/kvm`** để chạy Android Emulator không cần macOS runner đắt đỏ):

1. Khởi động backend + Postgres test (`apps/api`) trên runner `ubuntu-latest` (chuyển tiếp cổng qua `adb reverse tcp:3000 tcp:3000` cho emulator).
2. Build APK debug của `apps/mobile` (`npx expo prebuild --platform android && cd android && ./gradlew assembleDebug` kèm cache Gradle).
3. Dùng action `reactivecircus/android-emulator-runner@v2` (API level 34, `target: google_apis`, `arch: x86_64`, `profile: pixel_6`) chạy headless emulator.
4. Cài và chạy **Maestro CLI** với kịch bản `.maestro/offline-smoke.yaml`:
   - Mở app (cold start, không cần dev server Metro khi chạy bản release/bundled JS hoặc bundle sẵn vào APK).
   - Xác minh tạo ví mới + tạo giao dịch chi tiêu thành công khi offline.
   - Đóng hẳn app (`stopApp`) và mở lại (`launchApp`) để chứng minh dữ liệu đã ghi bền vào `expo-sqlite` thật trên Android.
   - Chuyển sang tab Thống kê / Ngân sách xác nhận không crash, không màn trắng, số dư hiển thị khớp.

### 3.2. Giới hạn của môi trường hiện tại (minh bạch)

- **Môi trường agent cục bộ (macOS sandbox):** Không thể tự bật GUI iOS Simulator / Android Emulator hay kết nối mạng tự do trong sandbox chuẩn để kiểm chứng tương tác UI trực tiếp.
- **GitHub Actions CI (`ubuntu-latest`):** Đủ điều kiện kỹ thuật để chạy headless Android Emulator + Maestro hoàn toàn tự động và xuất ảnh/video/log kết quả làm bằng chứng cho **Cổng Giai đoạn 4**.
