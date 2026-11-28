import type { FastifyInstance } from "fastify";

import {
  addAuditLog,
  addControlEvent,
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

import { environment } from "../config/environment.js";
import { requireControlPermission } from "../services/controlRouteGuard.js";
import { createDiscordAction, getDiscordAction, listDiscordActions } from "../services/discordActions.js";

function schemaIdentifier(): string {
  return `"${getDatabaseSchema().replaceAll('"', '""')}"`;
}

function isSnowflake(value: string): boolean {
  return /^\d{16,20}$/.test(value);
}

type MessageType = "text" | "embed";

type WelcomeSettingsBody = {
  publicEnabled?: boolean;
  publicChannelId?: string | null;
  publicMessageType?: MessageType;
  publicContent?: string;
  publicEmbed?: Record<string, unknown>;
  dmEnabled?: boolean;
  dmMessageType?: MessageType;
  dmContent?: string;
  dmEmbed?: Record<string, unknown>;
};

function normalizedType(value: unknown, fallback: MessageType): MessageType {
  return value === "text" || value === "embed" ? value : fallback;
}

export async function welcomeRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/welcome/settings", async (request, reply) => {
    const context = await requireControlPermission(request.headers.authorization, "welcome.view", reply);
    if (!context) return;
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const result = await database.query<{
      public_enabled: boolean;
      public_channel_id: string | null;
      public_message_type: MessageType;
      public_content: string;
      public_embed: Record<string, unknown>;
      dm_enabled: boolean;
      dm_message_type: MessageType;
      dm_content: string;
      dm_embed: Record<string, unknown>;
      updated_at: Date | string;
    }>(
      `
        SELECT public_enabled, public_channel_id::TEXT, public_message_type,
               public_content, public_embed, dm_enabled, dm_message_type,
               dm_content, dm_embed, updated_at
        FROM ${schema}.welcome_settings
        WHERE guild_id = $1
      `,
      [environment.mainGuildId]
    );
    const row = result.rows[0];
    return {
      success: true,
      data: row ? {
        publicEnabled: row.public_enabled,
        publicChannelId: row.public_channel_id,
        publicMessageType: row.public_message_type,
        publicContent: row.public_content,
        publicEmbed: row.public_embed ?? {},
        dmEnabled: row.dm_enabled,
        dmMessageType: row.dm_message_type,
        dmContent: row.dm_content,
        dmEmbed: row.dm_embed ?? {},
        updatedAt: row.updated_at
      } : {
        publicEnabled: false,
        publicChannelId: null,
        publicMessageType: "embed",
        publicContent: "",
        publicEmbed: {
          title: "👋 ¡Bienvenido a {server}!",
          description: "Hola {mention}, tu verificación se completó correctamente.",
          color: "#E77A18",
          footer: "VEXEN • Comunidad verificada"
        },
        dmEnabled: false,
        dmMessageType: "embed",
        dmContent: "",
        dmEmbed: {
          title: "✅ Verificación completada",
          description: "Bienvenido a {server}, {display_name}. Ya tienes acceso a la comunidad.",
          color: "#E77A18",
          footer: "VEXEN"
        },
        updatedAt: null
      },
      variables: ["{mention}","{username}","{display_name}","{server}","{members}","{avatar}","{verified_roles}"]
    };
  });

  app.put<{ Body: WelcomeSettingsBody }>("/api/welcome/settings", async (request, reply) => {
    const context = await requireControlPermission(request.headers.authorization, "welcome.configure", reply);
    if (!context) return;
    const channelId = request.body.publicChannelId?.trim() || null;
    if (channelId && !isSnowflake(channelId)) {
      return reply.code(400).send({ success: false, error: "INVALID_CHANNEL_ID", message: "El canal de bienvenida no es válido." });
    }
    const publicType = normalizedType(request.body.publicMessageType, "embed");
    const dmType = normalizedType(request.body.dmMessageType, "embed");
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    await database.query(
      `
        INSERT INTO ${schema}.welcome_settings (
          guild_id, public_enabled, public_channel_id, public_message_type,
          public_content, public_embed, dm_enabled, dm_message_type,
          dm_content, dm_embed, configured_by, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10::jsonb,$11,NOW())
        ON CONFLICT (guild_id) DO UPDATE SET
          public_enabled = EXCLUDED.public_enabled,
          public_channel_id = EXCLUDED.public_channel_id,
          public_message_type = EXCLUDED.public_message_type,
          public_content = EXCLUDED.public_content,
          public_embed = EXCLUDED.public_embed,
          dm_enabled = EXCLUDED.dm_enabled,
          dm_message_type = EXCLUDED.dm_message_type,
          dm_content = EXCLUDED.dm_content,
          dm_embed = EXCLUDED.dm_embed,
          configured_by = EXCLUDED.configured_by,
          updated_at = NOW()
      `,
      [
        environment.mainGuildId,
        Boolean(request.body.publicEnabled),
        channelId,
        publicType,
        String(request.body.publicContent ?? "").slice(0, 4000),
        JSON.stringify(request.body.publicEmbed ?? {}),
        Boolean(request.body.dmEnabled),
        dmType,
        String(request.body.dmContent ?? "").slice(0, 4000),
        JSON.stringify(request.body.dmEmbed ?? {}),
        context.userId
      ]
    );
    await addAuditLog({
      guildId: environment.mainGuildId,
      actorId: context.userId,
      action: "welcome_config_updated",
      targetType: "welcome",
      targetId: environment.mainGuildId,
      metadata: { publicEnabled: Boolean(request.body.publicEnabled), dmEnabled: Boolean(request.body.dmEnabled), publicChannelId: channelId }
    });
    await addControlEvent({
      guildId: environment.mainGuildId,
      topic: "welcome",
      entityId: environment.mainGuildId,
      eventType: "welcome_config_updated",
      payload: { actorId: context.userId, message: "La configuración de bienvenida fue actualizada." }
    });
    return { success: true };
  });

  app.post<{ Body: { kind?: "public" | "dm"; targetUserId?: string } }>("/api/welcome/test", async (request, reply) => {
    const context = await requireControlPermission(request.headers.authorization, "welcome.test", reply);
    if (!context) return;
    const kind = request.body.kind === "dm" ? "dm" : "public";
    const targetUserId = request.body.targetUserId?.trim() || null;
    if (kind === "dm" && (!targetUserId || !isSnowflake(targetUserId))) {
      return reply.code(400).send({ success: false, error: "INVALID_TARGET", message: "Selecciona un miembro válido para probar el Inbox." });
    }
    const action = await createDiscordAction({
      actorId: context.userId,
      actionType: kind === "dm" ? "welcome_test_dm" : "welcome_test_public",
      targetUserId,
      payload: { test: true },
      topic: "welcome",
      entityId: targetUserId ?? environment.mainGuildId
    });
    return reply.code(201).send({ success: true, data: action });
  });


  app.get<{ Params: { id: string } }>("/api/welcome/actions/:id", async (request, reply) => {
    const context = await requireControlPermission(request.headers.authorization, "welcome.view", reply);
    if (!context) return;
    if (!/^\d+$/.test(request.params.id)) return reply.code(400).send({ success: false, error: "INVALID_ACTION_ID" });
    const action = await getDiscordAction(request.params.id);
    if (!action || !action.actionType.startsWith("welcome_")) {
      return reply.code(404).send({ success: false, error: "ACTION_NOT_FOUND" });
    }
    return { success: true, data: action };
  });

  app.get<{ Querystring: { limit?: string } }>("/api/welcome/history", async (request, reply) => {
    const context = await requireControlPermission(request.headers.authorization, "welcome.view", reply);
    if (!context) return;
    const limit = Number.parseInt(request.query.limit ?? "30", 10);
    const data = await listDiscordActions({
      actionTypes: ["welcome_test_public","welcome_test_dm","welcome_public","welcome_dm"],
      limit: Number.isFinite(limit) ? limit : 30
    });
    return { success: true, data };
  });
}
