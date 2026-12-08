import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  closeTestContext,
  createTestContext,
  resetTestState,
  type TestContext,
} from "./helpers/test-app";

describe("trust proxy hops, X-Forwarded-For anti-spoofing, and per-account login throttling", () => {
  describe("with TRUST_PROXY_HOPS=1 (1 proxy hop, e.g. Render ingress)", () => {
    let ctx: TestContext;

    beforeAll(async () => {
      ctx = await createTestContext({ trustProxyHops: 1 });
    });

    beforeEach(async () => {
      await resetTestState(ctx.prisma, ctx.redis, ctx.storage);
    });

    afterAll(async () => {
      await closeTestContext(ctx);
    });

    it("extracts real rightmost client IP and blocks attackers forging leftmost X-Forwarded-For", async () => {
      const server = ctx.app.getHttpServer();

      let hit429 = false;
      for (let i = 0; i < 12; i += 1) {
        // Kẻ tấn công giả mạo phần bên trái của X-Forwarded-For qua mỗi request,
        // còn proxy hop #1 nối thêm IP thật (203.0.113.10) ở cuối header.
        const res = await request(server)
          .post("/auth/login")
          .set("X-Forwarded-For", `198.51.100.${i}, 203.0.113.10`)
          .send({ email: `ip-probe-${i}@example.com`, password: "WrongPassword123!" });
        if (res.status === 429) {
          hit429 = true;
          break;
        }
        expect(res.status).toBe(401);
      }
      expect(hit429).toBe(true);

      // Một người dùng khác có IP thật khác không bị ảnh hưởng bởi IP 203.0.113.10 đang bị chặn
      await request(server)
        .post("/auth/login")
        .set("X-Forwarded-For", "198.51.100.77")
        .send({ email: "innocent@example.com", password: "WrongPassword123!" })
        .expect(401);
    });

    it("enforces per-account rate limit on /auth/login even when distributed across distinct client IPs", async () => {
      const server = ctx.app.getHttpServer();

      for (let i = 1; i <= 5; i += 1) {
        await request(server)
          .post("/auth/login")
          .set("X-Forwarded-For", `203.0.113.${i}`)
          .send({ email: "TargetUser@Example.com", password: "WrongPassword123!" })
          .expect(401);
      }

      // Request thứ 6 từ IP thứ 6 hoàn toàn mới vẫn bị chặn 429 vì vượt ngưỡng tài khoản (limit=5)
      const blocked = await request(server)
        .post("/auth/login")
        .set("X-Forwarded-For", "203.0.113.6")
        .send({ email: "targetuser@example.com", password: "WrongPassword123!" })
        .expect(429);
      expect(blocked.headers["retry-after"]).toBeDefined();

      // Tài khoản khác từ chính IP thứ 6 vẫn đăng nhập bình thường (không bị khóa lây)
      await request(server)
        .post("/auth/login")
        .set("X-Forwarded-For", "203.0.113.6")
        .send({ email: "other-user@example.com", password: "WrongPassword123!" })
        .expect(401);
    });
  });

  describe("with TRUST_PROXY_HOPS=0 (direct connection, no proxy trusted)", () => {
    let ctx: TestContext;

    beforeAll(async () => {
      ctx = await createTestContext({ trustProxyHops: 0 });
    });

    beforeEach(async () => {
      await resetTestState(ctx.prisma, ctx.redis, ctx.storage);
    });

    afterAll(async () => {
      await closeTestContext(ctx);
    });

    it("ignores X-Forwarded-For completely and rate-limits by socket remoteAddress", async () => {
      const server = ctx.app.getHttpServer();

      let hit429 = false;
      for (let i = 0; i < 12; i += 1) {
        const res = await request(server)
          .post("/auth/login")
          .set("X-Forwarded-For", `198.51.100.${i}`)
          .send({ email: `direct-${i}@example.com`, password: "WrongPassword123!" });
        if (res.status === 429) {
          hit429 = true;
          break;
        }
        expect(res.status).toBe(401);
      }
      expect(hit429).toBe(true);
    });
  });
});
