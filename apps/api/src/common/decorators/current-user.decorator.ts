import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { AuthUser, RequestWithUser } from "../types/auth-user";

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser => {
    const req = ctx.switchToHttp().getRequest<RequestWithUser>();
    if (!req.user) {
      throw new Error("CurrentUser used without JwtAuthGuard");
    }
    return req.user;
  },
);
