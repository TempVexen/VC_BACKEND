import { welcomeRoutes } from "./routes/welcome.js";
import { inboxRoutes } from "./routes/inbox.js";
import { voiceRoutes } from "./routes/voice.js";
import { serverAdministrationRoutes } from "./routes/serverAdministration.js";
import { ticketRoutes } from "./routes/tickets.js";
import { verificationRoutes } from "./routes/verification.js";
import { controlEventRoutes } from "./routes/controlEvents.js";
import { controlSettingsRoutes } from "./routes/controlSettings.js";
import { appVersionRoutes } from "./routes/appVersion.js";
import { cleanupRoutes } from "./routes/cleanup.js";
import { auditLogRoutes } from "./routes/auditLogs.js";
import { authRoutes } from "./routes/auth.js";
import { linkedChannelRoutes } from "./routes/linkedChannels.js";
import { channelRoutes } from "./routes/channels.js";
import { roleRoutes } from "./routes/roles.js";
import { memberRoutes } from "./routes/members.js";
import { memberActionRoutes } from "./routes/memberActions.js";
import { bansRoutes } from "./routes/bans.js";
import { embedActionRoutes } from "./routes/embedActions.js";
import { autoroleRoutes } from "./routes/autoroles.js";
import { rolePanelRoutes } from "./routes/rolePanels.js";
import { rolePanelManagementRoutes } from "./routes/rolePanelManagement.js";
import { serverRoutes } from "./routes/server.js";
import { statisticsRoutes } from "./routes/statistics.js";
import Fastify, {
  type FastifyInstance
} from "fastify";

import cors from "@fastify/cors";

import { environment } from "./config/environment.js";
import { healthRoutes } from "./routes/health.js";
import { statusRoutes } from "./routes/status.js";
import { botRoutes } from "./routes/bot.js";

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    disableRequestLogging: true,
    bodyLimit: 16 * 1024 * 1024
  });

  await app.register(cors, {
    origin: environment.desktopOrigin,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    credentials: false
  });

  await app.register(appVersionRoutes);
  await app.register(authRoutes);
await app.register(healthRoutes);
  await app.register(statusRoutes);
  await app.register(statisticsRoutes);
  await app.register(serverRoutes);
  await app.register(autoroleRoutes);
  await app.register(rolePanelRoutes);
  await app.register(rolePanelManagementRoutes);
  await app.register(roleRoutes);
  await app.register(memberRoutes);
await app.register(memberActionRoutes);
  await app.register(bansRoutes);
  await app.register(embedActionRoutes);
  await app.register(channelRoutes);
  await app.register(linkedChannelRoutes);
  await app.register(botRoutes);
  await app.register(auditLogRoutes);
  await app.register(cleanupRoutes);
  await app.register(ticketRoutes);
  await app.register(verificationRoutes);
  await app.register(welcomeRoutes);
  await app.register(inboxRoutes);
  await app.register(voiceRoutes);
  await app.register(controlEventRoutes);
  await app.register(controlSettingsRoutes);
  await app.register(serverAdministrationRoutes);

  app.setNotFoundHandler(async (_request, reply) => {
    return reply.code(404).send({
      success: false,
      error: "NOT_FOUND",
      message: "La ruta solicitada no existe."
    });
  });

  app.setErrorHandler(async (error, _request, reply) => {
    console.error("[VEXEN API]", error);

    return reply.code(500).send({
      success: false,
      error: "INTERNAL_SERVER_ERROR",
      message: "Ocurrió un error interno en la API."
    });
  });

  return app;
}
