import { Controller, Get } from "@nestjs/common";
import { HealthService, type HealthStatus } from "./health.service";

@Controller("health")
export class HealthController {
  // Inject trực tiếp qua kiểu TypeScript (không dùng @Inject) để kiểm chứng emitDecoratorMetadata
  constructor(private readonly healthService: HealthService) {}

  @Get()
  getHealth(): HealthStatus {
    return this.healthService.getStatus();
  }
}
