import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { JwtAuthGuard } from "../common/guards/jwt-auth.guard";
import { getEnv } from "../config/env";
import { AuthController, MeController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { LoginAccountThrottlerGuard } from "./login-account-throttler.guard";
import { TokenService } from "./token.service";

@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: () => {
        const env = getEnv();
        return {
          secret: env.JWT_ACCESS_SECRET,
          signOptions: { expiresIn: env.JWT_ACCESS_TTL_SECONDS },
        };
      },
    }),
  ],
  controllers: [AuthController, MeController],
  providers: [AuthService, TokenService, JwtAuthGuard, LoginAccountThrottlerGuard],
  exports: [JwtModule, JwtAuthGuard, AuthService],
})
export class AuthModule {}
