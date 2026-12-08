import { randomUUID } from "node:crypto";
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import * as argon2 from "argon2";
import { PrismaService } from "../prisma/prisma.service";
import { TokenService } from "./token.service";

export interface AuthUserDto {
  id: string;
  email: string;
  timezone: string;
}

export interface AuthTokenResponse {
  user: AuthUserDto;
  accessToken: string;
  refreshToken: string;
}

export interface RefreshResponse {
  accessToken: string;
  refreshToken: string;
}

interface LockedRefreshRow {
  id: string;
  user_id: string;
  family_id: string;
  expires_at: Date;
  revoked_at: Date | null;
  email: string;
}

type RefreshTxnOutcome =
  | { status: "invalid" }
  | { status: "reused" }
  | { status: "expired" }
  | { status: "rotated"; userId: string; email: string; refreshToken: string };

export const ARGON2_HASH_OPTIONS = {
  type: argon2.argon2id,
  // Cỡ bộ nhớ OWASP khuyến nghị cho container nhỏ (512 MB RAM trên Render Free) để tránh OOM khi login/register đồng thời.
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
  ) {}

  async register(
    email: string,
    password: string,
    timezone = "Asia/Ho_Chi_Minh",
  ): Promise<AuthTokenResponse> {
    const passwordHash = await argon2.hash(password, ARGON2_HASH_OPTIONS);

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: { email, passwordHash, timezone },
        });
        await tx.userSyncCounter.create({
          data: { userId: user.id, lastVersion: 0n },
        });
        const refreshToken = await this.issueRefreshToken(tx, user.id, randomUUID());
        return { user, refreshToken };
      });

      const accessToken = await this.tokens.signAccessToken(created.user.id, created.user.email);
      return {
        user: {
          id: created.user.id,
          email: created.user.email,
          timezone: created.user.timezone,
        },
        accessToken,
        refreshToken: created.refreshToken,
      };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new ConflictException("Email already registered");
      }
      throw err;
    }
  }

  async login(email: string, password: string): Promise<AuthTokenResponse> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) {
      throw new UnauthorizedException("Invalid credentials");
    }

    const valid = await argon2.verify(user.passwordHash, password);
    if (!valid) {
      throw new UnauthorizedException("Invalid credentials");
    }

    const refreshToken = await this.prisma.$transaction((tx) =>
      this.issueRefreshToken(tx, user.id, randomUUID()),
    );
    const accessToken = await this.tokens.signAccessToken(user.id, user.email);

    return {
      user: {
        id: user.id,
        email: user.email,
        timezone: user.timezone,
      },
      accessToken,
      refreshToken,
    };
  }

  async refresh(rawRefreshToken: string): Promise<RefreshResponse> {
    const tokenHash = this.tokens.hashRefreshToken(rawRefreshToken);

    // IMPORTANT: Commit family revocation BEFORE throwing UnauthorizedException so Prisma does not roll it back.
    const outcome: RefreshTxnOutcome = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<LockedRefreshRow[]>`
        SELECT rt.id, rt.user_id, rt.family_id, rt.expires_at, rt.revoked_at, u.email
        FROM refresh_tokens rt
        JOIN users u ON u.id = rt.user_id
        WHERE rt.token_hash = ${tokenHash}
        FOR UPDATE OF rt
      `;
      const row = rows[0];
      if (!row) {
        return { status: "invalid" };
      }

      if (row.revoked_at !== null) {
        await tx.$executeRaw`
          UPDATE refresh_tokens
          SET revoked_at = now()
          WHERE family_id = ${row.family_id}::uuid AND revoked_at IS NULL
        `;
        return { status: "reused" };
      }

      if (row.expires_at.getTime() <= Date.now()) {
        await tx.refreshToken.update({
          where: { id: row.id },
          data: { revokedAt: new Date() },
        });
        return { status: "expired" };
      }

      const nextRaw = this.tokens.generateRefreshToken();
      const nextHash = this.tokens.hashRefreshToken(nextRaw);
      const nextCreated = await tx.refreshToken.create({
        data: {
          userId: row.user_id,
          familyId: row.family_id,
          tokenHash: nextHash,
          expiresAt: this.tokens.computeRefreshExpiry(),
        },
      });
      await tx.refreshToken.update({
        where: { id: row.id },
        data: {
          revokedAt: new Date(),
          replacedBy: nextCreated.id,
        },
      });

      return {
        status: "rotated",
        userId: row.user_id,
        email: row.email,
        refreshToken: nextRaw,
      };
    });

    if (outcome.status === "reused") {
      throw new UnauthorizedException("REFRESH_TOKEN_REUSED");
    }
    if (outcome.status === "invalid" || outcome.status === "expired") {
      throw new UnauthorizedException("INVALID_REFRESH_TOKEN");
    }

    const accessToken = await this.tokens.signAccessToken(outcome.userId, outcome.email);
    return {
      accessToken,
      refreshToken: outcome.refreshToken,
    };
  }

  async logout(rawRefreshToken: string): Promise<void> {
    const tokenHash = this.tokens.hashRefreshToken(rawRefreshToken);
    const existing = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      select: { familyId: true },
    });
    if (!existing) return;

    await this.prisma.refreshToken.updateMany({
      where: { familyId: existing.familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        timezone: true,
        createdAt: true,
      },
    });
    if (!user) {
      throw new NotFoundException("User not found");
    }
    return user;
  }

  async deleteAccount(userId: string, password: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true },
    });
    if (!user) {
      throw new NotFoundException("User not found");
    }

    const valid = await argon2.verify(user.passwordHash, password);
    if (!valid) {
      throw new ForbiddenException("Mật khẩu xác nhận không đúng");
    }

    await this.prisma.$transaction(async (tx) => {
      // Xóa tường minh theo thứ tự khóa ngoại (bảng con trước, phá tự tham chiếu replaced_by trên refresh_tokens).
      await tx.transaction.deleteMany({ where: { userId } });
      await tx.budget.deleteMany({ where: { userId } });
      await tx.category.deleteMany({ where: { userId } });
      await tx.wallet.deleteMany({ where: { userId } });
      await tx.processedOp.deleteMany({ where: { userId } });
      await tx.device.deleteMany({ where: { userId } });
      await tx.refreshToken.updateMany({ where: { userId }, data: { replacedBy: null } });
      await tx.refreshToken.deleteMany({ where: { userId } });
      await tx.userSyncCounter.deleteMany({ where: { userId } });
      await tx.user.deleteMany({ where: { id: userId } });
    });
  }

  private async issueRefreshToken(
    tx: Prisma.TransactionClient,
    userId: string,
    familyId: string,
  ): Promise<string> {
    const raw = this.tokens.generateRefreshToken();
    await tx.refreshToken.create({
      data: {
        userId,
        familyId,
        tokenHash: this.tokens.hashRefreshToken(raw),
        expiresAt: this.tokens.computeRefreshExpiry(),
      },
    });
    return raw;
  }
}
