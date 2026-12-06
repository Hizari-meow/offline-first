import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { getEnv } from "./config/env";

async function bootstrap(): Promise<void> {
  const env = getEnv();
  const app = await NestFactory.create(AppModule);
  if (env.TRUST_PROXY) {
    const adapter = app.getHttpAdapter().getInstance() as { set?: (k: string, v: unknown) => void };
    adapter.set?.("trust proxy", 1);
  }
  await app.listen(env.API_PORT);
}

void bootstrap();
