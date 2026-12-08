import { createHash } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  closeTestContext,
  createTestContext,
  resetTestState,
  type TestContext,
} from "./helpers/test-app";

describe("Auth E2E (register, login, /me, refresh rotation + family reuse revocation, Redis rate limit)", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext();
  });

  beforeEach(async () => {
    await resetTestState(ctx.prisma, ctx.redis);
  });

  afterAll(async () => {
    await closeTestContext(ctx);
  });

  it("registers user with argon2id password hash, logs in, reads /me, and rejects duplicate citext emails", async () => {
    const server = ctx.app.getHttpServer();

    const reg = await request(server)
      .post("/auth/register")
      .send({ email: "Alice@Example.com", password: "StrongPassword123!" })
      .expect(201);

    expect(reg.body.user.email).toBe("Alice@Example.com");
    expect(reg.body.accessToken).toEqual(expect.any(String));
    expect(reg.body.refreshToken).toEqual(expect.any(String));

    // Refresh token must ONLY be stored hashed (SHA-256) in refresh_tokens
    const expectedHash = createHash("sha256").update(String(reg.body.refreshToken)).digest("hex");
    const tokenRows = await ctx.prisma.refreshToken.findMany({
      where: { userId: reg.body.user.id },
    });
    expect(tokenRows).toHaveLength(1);
    expect(tokenRows[0]?.tokenHash).toBe(expectedHash);
    expect(tokenRows[0]?.tokenHash).not.toBe(reg.body.refreshToken);

    const dbUser = await ctx.prisma.user.findUniqueOrThrow({
      where: { id: reg.body.user.id },
    });
    expect(dbUser.passwordHash.startsWith("$argon2id$v=19$m=19456,t=2,p=1$")).toBe(true);

    // Duplicate email with different case must be rejected by citext UNIQUE
    await request(server)
      .post("/auth/register")
      .send({ email: "alice@example.com", password: "StrongPassword123!" })
      .expect(409);

    // Wrong password rejected
    await request(server)
      .post("/auth/login")
      .send({ email: "alice@example.com", password: "WrongPassword!" })
      .expect(401);

    // Valid login works case-insensitively
    const login = await request(server)
      .post("/auth/login")
      .send({ email: "alice@example.com", password: "StrongPassword123!" })
      .expect(200);

    await request(server).get("/me").expect(401);
    const me = await request(server)
      .get("/me")
      .set("Authorization", `Bearer ${login.body.accessToken}`)
      .expect(200);
    expect(me.body.id).toBe(reg.body.user.id);
    expect(me.body).not.toHaveProperty("passwordHash");
  });

  it("rotates refresh tokens and revokes the entire token family upon reuse detection", async () => {
    const server = ctx.app.getHttpServer();

    const reg = await request(server)
      .post("/auth/register")
      .send({ email: "bob@example.com", password: "StrongPassword123!" })
      .expect(201);

    const rt1: string = reg.body.refreshToken;

    // 1. Rotate RT1 -> RT2
    const rot1 = await request(server)
      .post("/auth/refresh")
      .send({ refreshToken: rt1 })
      .expect(200);
    const rt2: string = rot1.body.refreshToken;
    expect(rt2).not.toBe(rt1);

    // 2. Rotate RT2 -> RT3
    const rot2 = await request(server)
      .post("/auth/refresh")
      .send({ refreshToken: rt2 })
      .expect(200);
    const rt3: string = rot2.body.refreshToken;
    expect(rt3).not.toBe(rt2);

    // 3. Attacker replays revoked RT1 -> 401 AND entire family is revoked!
    await request(server).post("/auth/refresh").send({ refreshToken: rt1 }).expect(401);

    // 4. Legitimate user's active RT3 is now ALSO revoked because of family compromise
    await request(server).post("/auth/refresh").send({ refreshToken: rt3 }).expect(401);
  });

  it("revokes refresh family on logout", async () => {
    const server = ctx.app.getHttpServer();
    const reg = await request(server)
      .post("/auth/register")
      .send({ email: "carol@example.com", password: "StrongPassword123!" })
      .expect(201);

    await request(server)
      .post("/auth/logout")
      .send({ refreshToken: reg.body.refreshToken })
      .expect(200);

    await request(server)
      .post("/auth/refresh")
      .send({ refreshToken: reg.body.refreshToken })
      .expect(401);
  });

  it("enforces Redis-backed rate limiting (429 Too Many Requests) on /auth/login", async () => {
    const server = ctx.app.getHttpServer();

    let hit429 = false;
    for (let i = 0; i < 15; i += 1) {
      const res = await request(server)
        .post("/auth/login")
        .send({ email: "nobody@example.com", password: "WrongPassword123!" });
      if (res.status === 429) {
        hit429 = true;
        break;
      }
      expect(res.status).toBe(401);
    }

    expect(hit429).toBe(true);
    const redisKeys = await ctx.redis.getClient().keys("*");
    expect(redisKeys.length).toBeGreaterThan(0);
  });
});
