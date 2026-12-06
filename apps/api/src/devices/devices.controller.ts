import { BadRequestException, Body, Controller, HttpCode, Post, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../common/guards/jwt-auth.guard";
import type { AuthUser } from "../common/types/auth-user";
import { DevicesService } from "./devices.service";

const deviceSchema = z.object({
  deviceId: z.uuid(),
  platform: z.enum(["ios", "android"]),
  pushToken: z.string().max(512).nullable().optional(),
});

@Controller("devices")
@UseGuards(JwtAuthGuard)
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Post()
  @HttpCode(200)
  async register(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const parsed = deviceSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues.map((i) => i.message).join("; "));
    }
    await this.devices.registerDevice(
      user.userId,
      parsed.data.deviceId,
      parsed.data.platform,
      parsed.data.pushToken ?? null,
    );
    return { ok: true };
  }
}
