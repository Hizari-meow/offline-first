import { createHash, randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { getEnv } from "../config/env";

@Injectable()
export class TokenService {
  constructor(private readonly jwt: JwtService) {}

  async signAccessToken(userId: string, email: string): Promise<string> {
    return this.jwt.signAsync({
      sub: userId,
      email,
      type: "access",
    });
  }

  generateRefreshToken(): string {
    return randomBytes(32).toString("base64url");
  }

  hashRefreshToken(rawToken: string): string {
    return createHash("sha256").update(rawToken).digest("hex");
  }

  computeRefreshExpiry(now: Date = new Date()): Date {
    const env = getEnv();
    return new Date(now.getTime() + env.REFRESH_TOKEN_TTL_DAYS * 86_400_000);
  }
}
