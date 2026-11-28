import type { FastifyInstance } from "fastify";

import {
  addAuditLog,
  addControlEvent,
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

import { environment } from "../config/environment.js";
import { requireAnyControlPermission, requireControlPermission } from "../services/controlRouteGuard.js";
import { createDiscordAction, getDiscordAction, listDiscordActions } from "../services/discordActions.js";

function schemaIdentifier(): string {
  return `"${getDatabaseSchema().replaceAll('"', '""')}"`;
}

function isSnowflake(value: string): boolean {
  return /^\d{16,20}$/.test(value);
}

function intInRange(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

type VoiceRoleRuleInput = {
  roleId?: string;
  priority?: number;
  canCreate?: boolean;
  cooldownSeconds?: number | null;
  maxUserLimit?: number | null;
  maxChannelsPerUser?: number | null;
};

type VoiceSettingsBody = {
  enabled?: boolean;
  creatorChannelId?: string | null;
  creatorChannelName?: string;
  panelChannelId?: string | null;
  panelChannelName?: string;
  categoryId?: string | null;
  defaultChannelName?: string;
  defaultUserLimit?: number;
  maxUserLimit?: number;
  defaultPrivate?: boolean;
  emptyDeleteDelaySeconds?: number;
  maxChannelsGlobal?: number;
  maxChannelsPerUser?: number;
  defaultCreationCooldownSeconds?: number;
  ownerPermissions?: Record<string, boolean>;
  panelMessage?: Record<string, unknown>;
  ownerInfoDmEnabled?: boolean;
  ownerInfoMessage?: Record<string, unknown>;
  roleRules?: VoiceRoleRuleInput[];
};

async function readVoiceState() {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const cursor = await database.query<{ id: string }>(
    `
      SELECT COALESCE(MAX(id), 0)::TEXT AS id
      FROM ${schema}.control_events
      WHERE guild_id = $1
        AND topic = ANY($2::TEXT[])
    `,
    [environment.mainGuildId, ["voice", "discord"]]
  );
  const settings = await database.query<any>(
    `
      SELECT guild_id::TEXT, enabled, creator_channel_id::TEXT, creator_channel_name,
             panel_channel_id::TEXT, panel_channel_name, category_id::TEXT,
             default_channel_name, default_user_limit, max_user_limit, default_private,
             empty_delete_delay_seconds, max_channels_global, max_channels_per_user,
             default_creation_cooldown_seconds, owner_permissions, panel_message,
             panel_message_id::TEXT, owner_info_dm_enabled, owner_info_message, updated_at
      FROM ${schema}.voice_settings
      WHERE guild_id = $1
    `,
    [environment.mainGuildId]
  );
  const rules = await database.query<any>(
    `
      SELECT role_id::TEXT, priority, can_create, cooldown_seconds,
             max_user_limit, max_channels_per_user, updated_at
      FROM ${schema}.voice_role_rules
      WHERE guild_id = $1
      ORDER BY priority DESC, role_id ASC
    `,
    [environment.mainGuildId]
  );
  const active = await database.query<any>(
    `
      SELECT tvc.channel_id::TEXT, tvc.owner_user_id::TEXT,
             gc.name AS channel_name,
             gm.display_name AS owner_display_name,
             gm.username AS owner_username,
             tvc.user_limit, tvc.member_count, tvc.private,
             tvc.created_at, tvc.last_active_at, tvc.updated_at
      FROM ${schema}.temporary_voice_channels tvc
      LEFT JOIN ${schema}.guild_channels gc
        ON gc.guild_id = tvc.guild_id
       AND gc.channel_id = tvc.channel_id
      LEFT JOIN ${schema}.guild_members gm
        ON gm.guild_id = tvc.guild_id
       AND gm.user_id = tvc.owner_user_id
      WHERE tvc.guild_id = $1
      ORDER BY tvc.created_at DESC
    `,
    [environment.mainGuildId]
  );
  const row = settings.rows[0];
  const defaults = {
    enabled: false,
    creatorChannelId: null,
    creatorChannelName: "➕・crear-vc",
    panelChannelId: null,
    panelChannelName: "🎛️・panel-vc",
    categoryId: null,
    defaultChannelName: "🔊・{display_name}",
    defaultUserLimit: 0,
    maxUserLimit: 10,
    defaultPrivate: false,
    emptyDeleteDelaySeconds: 10,
    maxChannelsGlobal: 50,
    maxChannelsPerUser: 1,
    defaultCreationCooldownSeconds: 60,
    ownerPermissions: { rename: true, limit: true, privacy: true, allow: true, block: true, invite: true, kick: true, transfer: true, region: false, delete: true },
    panelMessage: { type: "embed", content: "", embed: { title: "🎧 CONTROL DE TU CANAL DE VOZ", description: "Administra tu canal temporal de forma privada.", color: "#E77A18", footer: "VEXEN • Voz temporal" }, buttonLabel: "Administrar mi VC", buttonEmoji: "🎛️", buttonStyle: "primary" },
    panelMessageId: null,
    ownerInfoDmEnabled: true,
    ownerInfoMessage: { type: "embed", content: "", embed: { title: "🎧 TU CANAL DE VOZ FUE CREADO", description: "Consulta tus límites y permisos efectivos desde el panel VC.", color: "#E77A18", footer: "VEXEN • Voz temporal" } },
    updatedAt: null
  };
  const data = row ? {
    enabled: row.enabled,
    creatorChannelId: row.creator_channel_id,
    creatorChannelName: row.creator_channel_name,
    panelChannelId: row.panel_channel_id,
    panelChannelName: row.panel_channel_name,
    categoryId: row.category_id,
    defaultChannelName: row.default_channel_name,
    defaultUserLimit: row.default_user_limit,
    maxUserLimit: row.max_user_limit,
    defaultPrivate: row.default_private,
    emptyDeleteDelaySeconds: row.empty_delete_delay_seconds,
    maxChannelsGlobal: row.max_channels_global,
    maxChannelsPerUser: row.max_channels_per_user,
    defaultCreationCooldownSeconds: row.default_creation_cooldown_seconds,
    ownerPermissions: row.owner_permissions ?? defaults.ownerPermissions,
    panelMessage: row.panel_message ?? defaults.panelMessage,
    panelMessageId: row.panel_message_id,
    ownerInfoDmEnabled: row.owner_info_dm_enabled,
    ownerInfoMessage: row.owner_info_message ?? defaults.ownerInfoMessage,
    updatedAt: row.updated_at
  } : defaults;
  return {
    ...data,
    eventCursor: cursor.rows[0]?.id ?? "0",
    roleRules: rules.rows.map((rule: any) => ({
      roleId: rule.role_id,
      priority: rule.priority,
      canCreate: rule.can_create,
      cooldownSeconds: rule.cooldown_seconds,
      maxUserLimit: rule.max_user_limit,
      maxChannelsPerUser: rule.max_channels_per_user,
      updatedAt: rule.updated_at
    })),
    activeChannels: active.rows.map((item: any) => ({
      channelId: item.channel_id,
      channelName: item.channel_name ?? null,
      ownerUserId: item.owner_user_id,
      ownerDisplayName: item.owner_display_name ?? null,
      ownerUsername: item.owner_username ?? null,
      userLimit: item.user_limit,
      memberCount: item.member_count ?? 0,
      private: item.private,
      createdAt: item.created_at,
      lastActiveAt: item.last_active_at,
      updatedAt: item.updated_at
    }))
  };
}

export async function voiceRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/voice", async (request, reply) => {
    const context = await requireControlPermission(request.headers.authorization, "voice.view", reply);
    if (!context) return;
    return { success: true, data: await readVoiceState() };
  });

  app.put<{ Body: VoiceSettingsBody }>("/api/voice", async (request, reply) => {
    const context = await requireControlPermission(request.headers.authorization, "voice.configure", reply);
    if (!context) return;
    const creatorChannelId = request.body.creatorChannelId?.trim() || null;
    const panelChannelId = request.body.panelChannelId?.trim() || null;
    const categoryId = request.body.categoryId?.trim() || null;
    for (const [label, value] of [["canal creador", creatorChannelId],["canal del panel", panelChannelId],["categoría", categoryId]] as const) {
      if (value && !isSnowflake(value)) return reply.code(400).send({ success: false, error: "INVALID_CHANNEL", message: `El ${label} no es válido.` });
    }
    const roleRules = Array.isArray(request.body.roleRules) ? request.body.roleRules : [];
    for (const rule of roleRules) {
      if (!rule.roleId || !isSnowflake(rule.roleId)) return reply.code(400).send({ success: false, error: "INVALID_ROLE_RULE", message: "Una regla por rol contiene un rol inválido." });
    }
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const client = await database.connect();
    const ownerPermissions = request.body.ownerPermissions ?? {};
    try {
      await client.query("BEGIN");
      await client.query(
        `
          INSERT INTO ${schema}.voice_settings (
            guild_id, enabled, creator_channel_id, creator_channel_name,
            panel_channel_id, panel_channel_name, category_id, default_channel_name,
            default_user_limit, max_user_limit, default_private,
            empty_delete_delay_seconds, max_channels_global, max_channels_per_user,
            default_creation_cooldown_seconds, owner_permissions, panel_message,
            owner_info_dm_enabled, owner_info_message, configured_by, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,$18,$19::jsonb,$20,NOW())
          ON CONFLICT (guild_id) DO UPDATE SET
            enabled=EXCLUDED.enabled,
            creator_channel_id=EXCLUDED.creator_channel_id,
            creator_channel_name=EXCLUDED.creator_channel_name,
            panel_channel_id=EXCLUDED.panel_channel_id,
            panel_channel_name=EXCLUDED.panel_channel_name,
            category_id=EXCLUDED.category_id,
            default_channel_name=EXCLUDED.default_channel_name,
            default_user_limit=EXCLUDED.default_user_limit,
            max_user_limit=EXCLUDED.max_user_limit,
            default_private=EXCLUDED.default_private,
            empty_delete_delay_seconds=EXCLUDED.empty_delete_delay_seconds,
            max_channels_global=EXCLUDED.max_channels_global,
            max_channels_per_user=EXCLUDED.max_channels_per_user,
            default_creation_cooldown_seconds=EXCLUDED.default_creation_cooldown_seconds,
            owner_permissions=EXCLUDED.owner_permissions,
            panel_message=EXCLUDED.panel_message,
            owner_info_dm_enabled=EXCLUDED.owner_info_dm_enabled,
            owner_info_message=EXCLUDED.owner_info_message,
            configured_by=EXCLUDED.configured_by,
            updated_at=NOW()
        `,
        [
          environment.mainGuildId,
          Boolean(request.body.enabled),
          creatorChannelId,
          String(request.body.creatorChannelName ?? "➕・crear-vc").trim().slice(0, 100) || "➕・crear-vc",
          panelChannelId,
          String(request.body.panelChannelName ?? "🎛️・panel-vc").trim().slice(0, 100) || "🎛️・panel-vc",
          categoryId,
          String(request.body.defaultChannelName ?? "🔊・{display_name}").trim().slice(0, 100) || "🔊・{display_name}",
          intInRange(request.body.defaultUserLimit, 0, 0, 99),
          intInRange(request.body.maxUserLimit, 10, 0, 99),
          Boolean(request.body.defaultPrivate),
          intInRange(request.body.emptyDeleteDelaySeconds, 10, 0, 3600),
          intInRange(request.body.maxChannelsGlobal, 50, 1, 500),
          intInRange(request.body.maxChannelsPerUser, 1, 1, 10),
          intInRange(request.body.defaultCreationCooldownSeconds, 60, 0, 86400),
          JSON.stringify(ownerPermissions),
          JSON.stringify(request.body.panelMessage ?? {}),
          request.body.ownerInfoDmEnabled !== false,
          JSON.stringify(request.body.ownerInfoMessage ?? {}),
          context.userId
        ]
      );
      await client.query(`DELETE FROM ${schema}.voice_role_rules WHERE guild_id = $1`, [environment.mainGuildId]);
      for (const rule of roleRules) {
        await client.query(
          `
            INSERT INTO ${schema}.voice_role_rules (
              guild_id, role_id, priority, can_create, cooldown_seconds,
              max_user_limit, max_channels_per_user, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
          `,
          [
            environment.mainGuildId,
            rule.roleId,
            intInRange(rule.priority, 0, -10000, 10000),
            rule.canCreate !== false,
            rule.cooldownSeconds == null ? null : intInRange(rule.cooldownSeconds, 0, 0, 86400),
            rule.maxUserLimit == null ? null : intInRange(rule.maxUserLimit, 0, 0, 99),
            rule.maxChannelsPerUser == null ? null : intInRange(rule.maxChannelsPerUser, 1, 1, 10)
          ]
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    const action = await createDiscordAction({
      actorId: context.userId,
      actionType: "voice_sync_infrastructure",
      payload: { reason: "voice_settings_updated" },
      topic: "voice",
      entityId: environment.mainGuildId
    });
    await addAuditLog({ guildId: environment.mainGuildId, actorId: context.userId, action: "voice_config_updated", targetType: "voice", targetId: environment.mainGuildId, metadata: { syncActionId: action.id } });
    await addControlEvent({ guildId: environment.mainGuildId, topic: "voice", entityId: environment.mainGuildId, eventType: "voice_config_updated", payload: { actorId: context.userId, actionId: action.id, message: "La configuración de voz temporal fue actualizada." } });
    return { success: true, data: await readVoiceState(), action };
  });

  app.post("/api/voice/publish-panel", async (request, reply) => {
    const context = await requireControlPermission(request.headers.authorization, "voice.configure", reply);
    if (!context) return;
    const action = await createDiscordAction({ actorId: context.userId, actionType: "voice_publish_panel", payload: {}, topic: "voice", entityId: environment.mainGuildId });
    return reply.code(201).send({ success: true, data: action });
  });

  app.post<{ Params: { channelId: string } }>("/api/voice/channels/:channelId/close", async (request, reply) => {
    const context = await requireControlPermission(request.headers.authorization, "voice.manage", reply);
    if (!context) return;
    if (!isSnowflake(request.params.channelId)) return reply.code(400).send({ success: false, error: "INVALID_CHANNEL_ID" });
    const action = await createDiscordAction({ actorId: context.userId, actionType: "voice_admin_close", channelId: request.params.channelId, payload: {}, topic: "voice", entityId: request.params.channelId });
    return reply.code(201).send({ success: true, data: action });
  });

  app.post<{ Params: { channelId: string }; Body: { ownerUserId?: string } }>("/api/voice/channels/:channelId/transfer", async (request, reply) => {
    const context = await requireControlPermission(request.headers.authorization, "voice.manage", reply);
    if (!context) return;
    const ownerUserId = request.body.ownerUserId?.trim() || "";
    if (!isSnowflake(request.params.channelId) || !isSnowflake(ownerUserId)) return reply.code(400).send({ success: false, error: "INVALID_TARGET" });
    const action = await createDiscordAction({ actorId: context.userId, actionType: "voice_admin_transfer", channelId: request.params.channelId, targetUserId: ownerUserId, payload: {}, topic: "voice", entityId: request.params.channelId });
    return reply.code(201).send({ success: true, data: action });
  });

  app.patch<{ Params: { channelId: string }; Body: { name?: string; userLimit?: number; private?: boolean } }>("/api/voice/channels/:channelId", async (request, reply) => {
    const context = await requireControlPermission(request.headers.authorization, "voice.manage", reply);
    if (!context) return;
    if (!isSnowflake(request.params.channelId)) return reply.code(400).send({ success: false, error: "INVALID_CHANNEL_ID" });
    const payload = {
      ...(request.body.name !== undefined ? { name: String(request.body.name).trim().slice(0, 100) } : {}),
      ...(request.body.userLimit !== undefined ? { userLimit: intInRange(request.body.userLimit, 0, 0, 99) } : {}),
      ...(request.body.private !== undefined ? { private: Boolean(request.body.private) } : {})
    };
    const action = await createDiscordAction({ actorId: context.userId, actionType: "voice_admin_update", channelId: request.params.channelId, payload, topic: "voice", entityId: request.params.channelId });
    return reply.code(201).send({ success: true, data: action });
  });


  app.get<{ Params: { id: string } }>("/api/voice/actions/:id", async (request, reply) => {
    const context = await requireAnyControlPermission(request.headers.authorization, ["voice.view","voice.configure","voice.manage"], reply);
    if (!context) return;
    if (!/^\d+$/.test(request.params.id)) return reply.code(400).send({ success: false, error: "INVALID_ACTION_ID" });
    const action = await getDiscordAction(request.params.id);
    if (!action || !action.actionType.startsWith("voice_")) {
      return reply.code(404).send({ success: false, error: "ACTION_NOT_FOUND" });
    }
    return { success: true, data: action };
  });

  app.get<{ Querystring: { limit?: string } }>("/api/voice/history", async (request, reply) => {
    const context = await requireAnyControlPermission(request.headers.authorization, ["voice.view","voice.manage"], reply);
    if (!context) return;
    const limit = Number.parseInt(request.query.limit ?? "50", 10);
    const data = await listDiscordActions({ actionTypes: ["voice_sync_infrastructure","voice_publish_panel","voice_admin_close","voice_admin_transfer","voice_admin_update"], limit: Number.isFinite(limit) ? limit : 50 });
    return { success: true, data };
  });
}
