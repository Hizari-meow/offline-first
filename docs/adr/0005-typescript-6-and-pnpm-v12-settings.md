# ADR-0005: Hạ TypeScript 7 → 6, `moduleResolution: Bundler`, `allowBuilds` và `verifyDepsBeforeRun: false`

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-06
- **Người quyết định:** Tech Lead / Architect, DevOps Engineer & Project Owner

## Bối cảnh

Khi khởi tạo monorepo với `pnpm@12.9.1` trong môi trường thực tế (`Node v24.16.0`), có 4 điểm tương thích công cụ phát sinh cần chốt tường minh thay vì để ngầm định:

1. Lệnh cài đặt mặc định kéo `typescript@7.0.2` (bản native compiler `tsgo`), khiến `@nestjs/cli@12.0.15` (`nest build`) lỗi vì TypeScript 7.0 chỉ ship binary `tsc`, chưa cung cấp JS Compiler API (dự kiến 7.1 mới bổ sung).
2. TypeScript 6–7 đã loại bỏ `"moduleResolution": "Node"` (`node10`) và trong TS 6 mảng `types` mặc định không tự nạp toàn bộ `@types/*` nếu không khai báo.
3. `pnpm v12` đổi cấu hình cho phép script postinstall từ `package.json` (`pnpm.onlyBuiltDependencies`) sang `pnpm-workspace.yaml` (`allowBuilds`), đồng thời mặc định bật `verifyDepsBeforeRun: true`.
4. `expo@58.1.1` khóa `react@19.3.0`, còn phụ thuộc bắc cầu của `expo-router@58.0.34` kéo `react-dom@19.3.1` gây cảnh báo lệch peer dependency.

## Các lựa chọn đã cân nhắc

1. **Giữ TypeScript 7 và thay `nest build` bằng `tsc` thuần:** Phá bỏ tích hợp chuẩn của `@nestjs/cli` (schematics, watch, compiler plugins) và dễ vướng thêm công cụ khác dùng TS Compiler API (`typescript-eslint`).
2. **Dùng TypeScript `^6.0.3` + `moduleResolution: "Bundler"`:** Hỗ trợ đầy đủ JS Compiler API cho `@nestjs/cli`, `typescript-eslint`, và Expo SDK 58.
3. **Giữ `verifyDepsBeforeRun: true` vs đặt `verifyDepsBeforeRun: false`:**
   - Để `true`: mỗi lệnh `pnpm test`/`lint`/`typecheck` hoặc hook `husky` khi chạy trong môi trường cô lập (sandbox không truy cập được global pnpm store hoặc máy đang offline) sẽ tự động kích hoạt tải mạng từ npm và thất bại nếu mất mạng.
   - Đặt `false`: lệnh chạy hoàn toàn dựa trên `node_modules` đã cài sẵn, nhanh và chạy được offline 100%.

## Quyết định

1. **Dùng `typescript@^6.0.3`** đồng bộ ở `packages/sync-core`, `apps/api`, `apps/mobile`; khai báo `"types": ["node"]` tường minh trong `apps/api/tsconfig*.json`.
2. **Dùng `"moduleResolution": "Bundler"`** cho `sync-core` và `api` (khớp với `expo/tsconfig.base` ở `mobile`), kết hợp `"module": "CommonJS"` khi build `sync-core` để mọi runtime tiêu thụ thống nhất.
3. **Cấu hình `pnpm-workspace.yaml` chuẩn `pnpm v12`:**
   - Khai báo tường minh `allowBuilds` cho `@parcel/watcher`, `@swc/core`, `esbuild`.
   - Khóa `overrides: { "react-dom": "19.3.0" }` khớp với `react@19.3.0` của Expo SDK 58 để loại bỏ hoàn toàn cảnh báo peer dependency.
4. **Giữ `verifyDepsBeforeRun: false` trong `pnpm-workspace.yaml`:**
   - **Lý do giữ:** App và quy trình phát triển cần chạy test/lint/typecheck ổn định kể cả khi không có mạng hoặc trong sandbox hạn chế truy cập store ngoài workspace.
   - **Rủi ro đã nhận diện:** Nếu lập trình viên kéo commit mới có thay đổi `pnpm-lock.yaml` mà quên chạy `pnpm install`, script cục bộ sẽ chạy trên `node_modules` cũ và có thể cho kết quả lệch với máy sạch.
   - **Biện pháp giảm thiểu:** Bắt buộc chạy `pnpm install --frozen-lockfile` trên GitHub Actions CI (`.github/workflows/ci.yml`) cho mọi `push` và `pull_request` như cổng nghiệm thu chính thức trên máy sạch.

## Đánh đổi

- Chưa dùng ngay bản native `tsgo` của TypeScript 7.0 để đổi lấy tính tương thích trọn vẹn với NestJS CLI và toàn bộ hệ sinh thái tooling hiện tại; sẽ đánh giá nâng cấp lên TypeScript 7.1+ sau khi TS Compiler API chính thức trở lại.
