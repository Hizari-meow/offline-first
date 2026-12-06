import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { pullQuerySchema, type PushRequest } from "sync-core";
import { z } from "zod";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../common/guards/jwt-auth.guard";
import type { AuthUser } from "../common/types/auth-user";
import { SyncService } from "./sync.service";

const pushEnvelopeSchema = z.object({
  deviceId: z.string().min(1).max(128),
  ops: z
    .array(
      z.object({
        opId: z.uuid(),
        entity: z.enum(["transaction", "wallet", "category", "budget"]),
        payload: z.record(z.string(), z.unknown()),
      }),
    )
    .max(200),
});

@Controller("sync")
@UseGuards(JwtAuthGuard)
export class SyncController {
  constructor(private readonly sync: SyncService) {}

  @Post("push")
  @HttpCode(200)
  async push(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const parsed = pushEnvelopeSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues.map((i) => i.message).join("; "));
    }
    return this.sync.push(user.userId, parsed.data as unknown as PushRequest);
  }

  @Get("pull")
  async pull(
    @CurrentUser() user: AuthUser,
    @Query("since") since?: string,
    @Query("limit") limit?: string,
    @Query("deviceId") deviceId?: string,
  ) {
    const parsed = pullQuerySchema.safeParse({ since, limit });
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues.map((i) => i.message).join("; "));
    }
    return this.sync.pull(user.userId, parsed.data.since, parsed.data.limit, deviceId);
  }
}
