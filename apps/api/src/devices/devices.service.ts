import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class DevicesService {
  constructor(private readonly prisma: PrismaService) {}

  async registerDevice(
    userId: string,
    deviceId: string,
    platform: "ios" | "android",
    pushToken: string | null = null,
  ): Promise<void> {
    await this.prisma.device.upsert({
      where: { userId_id: { userId, id: deviceId } },
      update: {
        platform,
        pushToken,
        lastSeenAt: new Date(),
      },
      create: {
        userId,
        id: deviceId,
        platform,
        pushToken,
      },
    });
  }
}
