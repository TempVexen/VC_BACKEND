import type { FastifyInstance } from "fastify";

export async function healthRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get("/health", async () => ({
    success: true,
    service: "vexen-api",
    status: "online",
    version: "0.1.0",
    timestamp: new Date().toISOString()
  }));
}
