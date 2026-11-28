import {
  addControlEvent,
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

import { environment } from "../config/environment.js";

export type DiscordActionRow = {
  id: string;
  guild_id: string;
  bot_client_id: string | null;
  actor_id: string | null;
  action_type: string;
  target_user_id: string | null;
  channel_id: string | null;
  payload: Record<string, unknown>;
  status: "pending" | "processing" | "completed" | "failed";
  result: Record<string, unknown>;
  error_message: string | null;
  created_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  updated_at: Date | string;
};

export type DiscordAction = {
  id: string;
  guildId: string;
  botClientId: string | null;
  actorId: string | null;
  actionType: string;
  targetUserId: string | null;
  channelId: string | null;
  payload: Record<string, unknown>;
  status: "pending" | "processing" | "completed" | "failed";
  result: Record<string, unknown>;
  errorMessage: string | null;
  createdAt: Date | string;
  startedAt: Date | string | null;
  completedAt: Date | string | null;
  updatedAt: Date | string;
};

function schemaIdentifier(): string {
  return `"${getDatabaseSchema().replaceAll('"', '""')}"`;
}

export function serializeDiscordAction(row: DiscordActionRow): DiscordAction {
  return {
    id: String(row.id),
    guildId: String(row.guild_id),
    botClientId: row.bot_client_id ? String(row.bot_client_id) : null,
    actorId: row.actor_id ? String(row.actor_id) : null,
    actionType: row.action_type,
    targetUserId: row.target_user_id ? String(row.target_user_id) : null,
    channelId: row.channel_id ? String(row.channel_id) : null,
    payload: row.payload ?? {},
    status: row.status,
    result: row.result ?? {},
    errorMessage: row.error_message,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    updatedAt: row.updated_at
  };
}

export async function createDiscordAction(input: {
  actorId?: string | null;
  actionType: string;
  targetUserId?: string | null;
  channelId?: string | null;
  payload?: Record<string, unknown>;
  topic: "welcome" | "inbox" | "voice" | "discord";
  entityId?: string | null;
}): Promise<DiscordAction> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const result = await database.query<DiscordActionRow>(
    `
      INSERT INTO ${schema}.discord_actions (
        guild_id, bot_client_id, actor_id, action_type,
        target_user_id, channel_id, payload
      ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)
      RETURNING
        id::TEXT, guild_id::TEXT, bot_client_id::TEXT, actor_id::TEXT,
        action_type, target_user_id::TEXT, channel_id::TEXT, payload,
        status, result, error_message, created_at, started_at,
        completed_at, updated_at
    `,
    [
      environment.mainGuildId,
      environment.discordClientId,
      input.actorId ?? null,
      input.actionType,
      input.targetUserId ?? null,
      input.channelId ?? null,
      JSON.stringify(input.payload ?? {})
    ]
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error("No se pudo crear la acción de Discord.");
  }

  const action = serializeDiscordAction(row);

  await database.query(
    `SELECT pg_notify('vexen_discord_actions', $1)`,
    [JSON.stringify({
      guildId: environment.mainGuildId,
      botClientId: environment.discordClientId,
      actionId: action.id,
      actionType: action.actionType
    })]
  ).catch(() => undefined);

  await addControlEvent({
    guildId: environment.mainGuildId,
    topic: input.topic,
    entityId: input.entityId ?? action.id,
    eventType: "action_queued",
    payload: {
      actionId: action.id,
      actionType: action.actionType,
      targetUserId: action.targetUserId,
      channelId: action.channelId
    }
  });

  return action;
}

export async function getDiscordAction(actionId: string): Promise<DiscordAction | null> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const result = await database.query<DiscordActionRow>(
    `
      SELECT
        id::TEXT, guild_id::TEXT, bot_client_id::TEXT, actor_id::TEXT,
        action_type, target_user_id::TEXT, channel_id::TEXT, payload,
        status, result, error_message, created_at, started_at,
        completed_at, updated_at
      FROM ${schema}.discord_actions
      WHERE id = $1 AND guild_id = $2
      LIMIT 1
    `,
    [actionId, environment.mainGuildId]
  );
  return result.rows[0] ? serializeDiscordAction(result.rows[0]) : null;
}

export async function listDiscordActions(input: {
  actionTypes?: string[];
  limit?: number;
} = {}): Promise<DiscordAction[]> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const limit = Math.max(1, Math.min(200, input.limit ?? 50));
  const types = (input.actionTypes ?? []).filter(Boolean);
  const result = await database.query<DiscordActionRow>(
    `
      SELECT
        id::TEXT, guild_id::TEXT, bot_client_id::TEXT, actor_id::TEXT,
        action_type, target_user_id::TEXT, channel_id::TEXT, payload,
        status, result, error_message, created_at, started_at,
        completed_at, updated_at
      FROM ${schema}.discord_actions
      WHERE guild_id = $1
        AND ($2::TEXT[] IS NULL OR action_type = ANY($2::TEXT[]))
      ORDER BY created_at DESC, id DESC
      LIMIT $3
    `,
    [environment.mainGuildId, types.length > 0 ? types : null, limit]
  );
  return result.rows.map(serializeDiscordAction);
}
