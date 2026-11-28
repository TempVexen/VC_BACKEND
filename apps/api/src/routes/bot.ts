import type { FastifyInstance } from "fastify";

import { environment } from "../config/environment.js";
import {
  getBotStatus,
  registerBotHeartbeat
} from "../services/botStatus.js";

type HeartbeatBody = {
  username?: string;
  guildCount?: number;
  latency?: number;
  intents?: string[];
  permissions?: string[];
};

export async function botRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get("/api/bot/status", async () => ({
    success: true,
    data: getBotStatus(),
    timestamp: new Date().toISOString()
  }));

  app.post<{
    Body: HeartbeatBody;
  }>("/api/bot/heartbeat", async (request, reply) => {
    const authorization = request.headers.authorization;

    if (
      authorization !==
      `Bearer ${environment.botHeartbeatSecret}`
    ) {
      return reply.code(401).send({
        success: false,
        error: "UNAUTHORIZED",
        message: "Credenciales de heartbeat inválidas."
      });
    }

    const username = request.body?.username?.trim();
    const guildCount = request.body?.guildCount;
    const latency = request.body?.latency;

    if (
      !username ||
      typeof guildCount !== "number" ||
      typeof latency !== "number"
    ) {
      return reply.code(400).send({
        success: false,
        error: "INVALID_HEARTBEAT",
        message: "Los datos del heartbeat no son válidos."
      });
    }

    const status = registerBotHeartbeat({
      username,
      guildCount,
      latency,
      intents: Array.isArray(request.body?.intents) ? request.body.intents : [],
      permissions: Array.isArray(request.body?.permissions) ? request.body.permissions : []
    });

    return {
      success: true,
      data: status,
      timestamp: new Date().toISOString()
    };
  });
}
