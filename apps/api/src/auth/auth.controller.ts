import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Post,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { z } from "zod";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../common/guards/jwt-auth.guard";
import type { AuthUser } from "../common/types/auth-user";
import { AuthService } from "./auth.service";
import { LoginAccountThrottlerGuard } from "./login-account-throttler.guard";

const registerSchema = z.object({
  email: z.email(),
  password: z.string().min(8).max(128),
  timezone: z.string().min(1).max(64).optional(),
});

const loginSchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(128),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(16),
});

const deleteAccountSchema = z.object({
  password: z.string().min(1).max(128),
});

function parseBody<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new BadRequestException(parsed.error.issues.map((i) => i.message).join("; "));
  }
  return parsed.data;
}

@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post("register")
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  async register(@Body() body: unknown) {
    const dto = parseBody(registerSchema, body);
    return this.auth.register(dto.email, dto.password, dto.timezone);
  }

  @Post("login")
  @HttpCode(200)
  @UseGuards(LoginAccountThrottlerGuard)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  async login(@Body() body: unknown) {
    const dto = parseBody(loginSchema, body);
    return this.auth.login(dto.email, dto.password);
  }

  @Post("refresh")
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 15 } })
  async refresh(@Body() body: unknown) {
    const dto = parseBody(refreshSchema, body);
    return this.auth.refresh(dto.refreshToken);
  }

  @Post("logout")
  @HttpCode(200)
  async logout(@Body() body: unknown) {
    const dto = parseBody(refreshSchema, body);
    await this.auth.logout(dto.refreshToken);
    return { ok: true };
  }
}

@Controller()
export class MeController {
  constructor(private readonly auth: AuthService) {}

  @Get("me")
  @UseGuards(JwtAuthGuard)
  async me(@CurrentUser() user: AuthUser) {
    return this.auth.getMe(user.userId);
  }

  @Delete("me")
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @UseGuards(JwtAuthGuard)
  async deleteMe(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const dto = parseBody(deleteAccountSchema, body);
    await this.auth.deleteAccount(user.userId, dto.password);
    return { deleted: true };
  }
}
