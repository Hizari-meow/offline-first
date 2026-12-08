import { Catch, HttpException, type ArgumentsHost } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import * as Sentry from "@sentry/nestjs";
import { isApiSentryInitialized } from "./sentry";

@Catch()
export class SentryExceptionFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    const is5xxOrUnhandled = !(exception instanceof HttpException) || exception.getStatus() >= 500;
    if (is5xxOrUnhandled && isApiSentryInitialized()) {
      Sentry.captureException(exception);
    }
    super.catch(exception, host);
  }
}
