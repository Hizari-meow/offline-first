import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { EntityRepo } from "./entity.repo";
import { SyncController } from "./sync.controller";
import { SyncService } from "./sync.service";

@Module({
  imports: [AuthModule],
  controllers: [SyncController],
  providers: [SyncService, EntityRepo],
  exports: [SyncService],
})
export class SyncModule {}
