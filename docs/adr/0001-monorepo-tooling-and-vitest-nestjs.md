# ADR-0001: Công cụ Monorepo, định dạng build `sync-core` và Vitest với NestJS Decorator

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-05 (cập nhật 2026-12-06)
- **Người quyết định:** Tech Lead / Architect & Project Owner

## Bối cảnh

Dự án sử dụng monorepo `pnpm` gồm 3 package: `packages/sync-core` (logic thuần dùng chung), `apps/api` (NestJS) và `apps/mobile` (Expo + React Native). Cần chọn cách đóng gói `sync-core` và test runner sao cho cả NestJS (dùng `emitDecoratorMetadata` cho Dependency Injection) và Expo/Metro + Jest đều import và chạy trơn tru từ một nguồn sự thật.

## Các lựa chọn đã cân nhắc

1. **Test runner cho `apps/api`:**
   - **Jest (`ts-jest`)**: Mặc định của NestJS CLI, nhưng cấu hình ESM/TS trong monorepo chậm và lệch công cụ với `sync-core` (dùng Vitest + `fast-check`).
   - **Vitest + `unplugin-swc` (`@swc/core`)**: Tốc độ nhanh, dùng chung Vitest với `sync-core`, `unplugin-swc` biên dịch TypeScript giữ lại `emitDecoratorMetadata` (`design:paramtypes`) nên DI theo constructor của NestJS chạy chính xác.
2. **Cách `apps/api` và `apps/mobile` tiêu thụ `packages/sync-core`:**
   - **Export trực tiếp `.ts` thô**: Dễ lỗi module resolution hoặc thiếu metadata giữa Node CJS/ESM của NestJS và Metro/Jest của Expo.
   - **Biên dịch `sync-core` ra CommonJS + `.d.ts` (`dist/`)**: Mọi môi trường (`apps/api`, Metro bundler, `jest-expo`, Vitest) đều tiêu thụ cùng artifact chuẩn, có type đầy đủ và kiểm soát biên dịch bằng `tsc -p tsconfig.build.json`.
3. **Test runner cho `apps/mobile`:**
   - **`jest-expo`**: Bộ preset chính thức của Expo để mock runtime React Native/Expo chính xác.

## Quyết định

- Sử dụng **pnpm workspaces** cho monorepo (`apps/*`, `packages/*`).
- `packages/sync-core` biên dịch sang **CommonJS + declaration (`.d.ts`)** tại `dist/`; các script gốc (`test`, `lint`, `typecheck`, `build`) luôn build `sync-core` trước khi chạy trên workspace phụ thuộc.
- `packages/sync-core` và `apps/api` dùng **Vitest**; `apps/api` tích hợp **`unplugin-swc`** để hỗ trợ đầy đủ decorator và `emitDecoratorMetadata` của NestJS.
- `apps/mobile` dùng **`jest-expo`** với `transformIgnorePatterns` cấu hình nhận diện cấu trúc `.pnpm` và package nội bộ `sync-core`.
- **Phân tầng kiểm thử HTTP phía API:**
  - Tại Giai đoạn 0, `apps/api/test/health.spec.ts` kiểm tra DI container + decorator metadata trong bộ nhớ (không mở socket TCP) để `pnpm test` chạy an toàn trong cả môi trường sandbox hạn chế mạng.
  - Tại **Cổng Giai đoạn 3**, bắt buộc bổ sung test HTTP E2E thật bằng `supertest` cho toàn bộ tuyến HTTP, **bao gồm `GET /health`** (`health.e2e-spec.ts`) và các endpoint `/auth/*` (`auth.e2e-spec.ts`).

## Đánh đổi

- Khi sửa `packages/sync-core`, cần chạy bước build (đã tự động gắn trong các script gốc và `prepare`) để `apps/api` và `apps/mobile` nhận bản cập nhật mới nhất. Đổi lại, runtime resolution ổn định tuyệt đối trên cả Node và Metro/React Native.
