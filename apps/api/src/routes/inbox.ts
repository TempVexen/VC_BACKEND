import type { FastifyInstance } from "fastify";

import { addAuditLog } from "@vexmod/database";

import { environment } from "../config/environment.js";
import { requireAnyControlPermission, requireControlPermission } from "../services/controlRouteGuard.js";
import { createDiscordAction, getDiscordAction, listDiscordActions } from "../services/discordActions.js";

function isSnowflake(value: string): boolean {
  return /^\d{16,20}$/.test(value);
}

export async function inboxRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: {
    targetUserId?: string;
    messageType?: "text" | "embed";
    content?: string;
    embed?: Record<string, unknown>;
  } }>("/api/inbox", async (request, reply) => {
    const context = await requireControlPermission(request.headers.authorization, "inbox.send", reply);
    if (!context) return;
    const targetUserId = request.body.targetUserId?.trim() || "";
    if (!isSnowflake(targetUserId)) {
      return reply.code(400).send({ success: false, error: "INVALID_TARGET", message: "El destinatario no es válido." });
    }
    const messageType = request.body.messageType === "text" ? "text" : "embed";
    const content = String(request.body.content ?? "").trim().slice(0, 4000);
    const embed = request.body.embed ?? {};
    if (messageType === "text" && !content) {
      return reply.code(400).send({ success: false, error: "EMPTY_MESSAGE", message: "Escribe un mensaje antes de enviarlo." });
    }
    const action = await createDiscordAction({
      actorId: context.userId,
      actionType: "inbox_send",
      targetUserId,
      payload: { messageType, content, embed },
      topic: "inbox",
      entityId: targetUserId
    });
    await addAuditLog({
      guildId: environment.mainGuildId,
      actorId: context.userId,
      action: "inbox_queued",
      targetType: "member",
      targetId: targetUserId,
      metadata: { actionId: action.id, messageType }
    });
    return reply.code(201).send({ success: true, data: action });
  });

  app.get<{ Querystring: { limit?: string } }>("/api/inbox/history", async (request, reply) => {
    const context = await requireAnyControlPermission(request.headers.authorization, ["inbox.history","inbox.view"], reply);
    if (!context) return;
    const limit = Number.parseInt(request.query.limit ?? "50", 10);
    const data = await listDiscordActions({ actionTypes: ["inbox_send","welcome_dm","welcome_test_dm"], limit: Number.isFinite(limit) ? limit : 50 });
    return { success: true, data };
  });

  app.get<{ Params: { id: string } }>("/api/inbox/:id", async (request, reply) => {
    const context = await requireControlPermission(request.headers.authorization, "inbox.view", reply);
    if (!context) return;
    if (!/^\d+$/.test(request.params.id)) return reply.code(400).send({ success: false, error: "INVALID_ACTION_ID" });
    const action = await getDiscordAction(request.params.id);
    if (!action || !["inbox_send","welcome_dm","welcome_test_dm"].includes(action.actionType)) {
      return reply.code(404).send({ success: false, error: "ACTION_NOT_FOUND" });
    }
    return { success: true, data: action };
  });
}
