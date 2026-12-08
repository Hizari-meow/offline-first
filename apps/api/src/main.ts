import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { configureNestApp } from "./bootstrap";
import { getEnv } from "./config/env";
import { initApiSentry } from "./observability/sentry";

async function bootstrap(): Promise<void> {
  const env = getEnv();
  initApiSentry(env);
  const app = await NestFactory.create(AppModule);
  configureNestApp(app, env);
  await app.listen(env.API_PORT);
}

void bootstrap();
