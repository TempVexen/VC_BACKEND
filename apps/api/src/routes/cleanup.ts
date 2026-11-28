import type { FastifyInstance } from "fastify";

import {
  addAuditLog,
  getDatabasePool,
  getDatabaseSchema,
  isGuildWhitelisted
} from "@vexmod/database";

import { environment } from "../config/environment.js";
import { requireControlPermission } from "../services/controlRouteGuard.js";
import type { ControlPermission } from "../services/controlPermissions.js";

type CleanupMode =
  | "all"
  | "hours"
  | "days"
  | "range"
  | "before";

type CleanupOperation = "delete" | "preview";
type CleanupSource = "manual" | "automatic";

type CleanupChannelBody = {
  items?: Array<{
    channelId?: string;
    intervalHours?: number;
    nextRunAt?: string;
    enabled?: boolean;
  }>;
};

type CleanupChannelPatchBody = {
  channelIds?: string[];
  intervalHours?: number;
  nextRunAt?: string;
  enabled?: boolean;
};

type CleanupChannelDeleteBody = {
  channelIds?: string[];
};

type CreateCleanupActionBody = {
  channelIds?: string[];
  operation?: CleanupOperation;
  mode?: CleanupMode;
  hours?: number;
  days?: number;
  startAt?: string;
  endAt?: string;
  beforeAt?: string;
  preservePinned?: boolean;
};

type CleanupActionParams = { id: string };
type CleanupListQuery = { limit?: string };
type PendingQuery = { guildId?: string };
type ProgressBody = {
  deletedCount?: number;
  scannedCount?: number;
};
type CompleteBody = ProgressBody;
type FailedBody = { error?: string };

type CleanupChannelRow = {
  guild_id: string;
  channel_id: string;
  interval_hours: number;
  enabled: boolean;
  next_run_at: Date | string;
  last_clean_at: Date | string | null;
  last_deleted_count: number;
  created_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

type CleanupActionRow = {
  id: string;
  guild_id: string;
  actor_id: string | null;
  channel_id: string;
  source: CleanupSource;
  operation: CleanupOperation;
  mode: CleanupMode;
  start_at: Date | string | null;
  end_at: Date | string | null;
  preserve_pinned: boolean;
  status: string;
  scanned_count: number;
  deleted_count: number;
  error_message: string | null;
  created_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  updated_at: Date | string;
};

function schemaIdentifier(): string {
  const schema = getDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

function isSnowflake(value: string): boolean {
  return /^\d{16,20}$/.test(value);
}

function isActionId(value: string): boolean {
  return /^\d+$/.test(value);
}

function authorizeBot(authorization: string | undefined): boolean {
  return authorization === `Bearer ${environment.botHeartbeatSecret}`;
}

async function authenticateStaff(
  authorization: string | undefined,
  permission: ControlPermission,
  reply: import("fastify").FastifyReply
): Promise<{ user_id: string } | null> {
  const context = await requireControlPermission(authorization, permission, reply);
  return context ? { user_id: context.userId } : null;
}

function parseDate(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function serializeChannel(row: CleanupChannelRow) {
  return {
    guildId: row.guild_id,
    channelId: row.channel_id,
    intervalHours: row.interval_hours,
    enabled: row.enabled,
    nextRunAt: row.next_run_at,
    lastCleanAt: row.last_clean_at,
    lastDeletedCount: row.last_deleted_count,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeAction(row: CleanupActionRow) {
  return {
    id: row.id,
    guildId: row.guild_id,
    actorId: row.actor_id,
    channelId: row.channel_id,
    source: row.source,
    operation: row.operation,
    mode: row.mode,
    startAt: row.start_at,
    endAt: row.end_at,
    preservePinned: row.preserve_pinned,
    status: row.status,
    scannedCount: row.scanned_count,
    deletedCount: row.deleted_count,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    updatedAt: row.updated_at
  };
}

async function requireMainGuild(reply: any): Promise<string | null> {
  const guildId = environment.mainGuildId?.trim();

  if (!guildId || !isSnowflake(guildId)) {
    reply.code(500).send({
      success: false,
      error: "MAIN_GUILD_NOT_CONFIGURED",
      message: "El servidor principal de VEXEN no está configurado."
    });
    return null;
  }

  if (!(await isGuildWhitelisted(guildId))) {
    reply.code(403).send({
      success: false,
      error: "GUILD_NOT_AUTHORIZED",
      message: "El servidor no está autorizado."
    });
    return null;
  }

  return guildId;
}

async function validateMessageChannels(
  guildId: string,
  channelIds: string[]
): Promise<{ valid: boolean; missing: string[] }> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const unique = [...new Set(channelIds)];

  const result = await database.query<{ channel_id: string }>(
    `
      SELECT channel_id::TEXT AS channel_id
      FROM ${schema}.guild_channels
      WHERE guild_id = $1
        AND channel_id = ANY($2::BIGINT[])
        AND channel_type IN (0, 2, 5)
    `,
    [guildId, unique]
  );

  const found = new Set(result.rows.map((row) => String(row.channel_id)));
  const missing = unique.filter((id) => !found.has(id));
  return { valid: missing.length === 0, missing };
}

function normalizeChannelIds(raw: string[] | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((id) => String(id).trim()).filter(isSnowflake))];
}

function resolveActionWindow(body: CreateCleanupActionBody): {
  mode: CleanupMode;
  startAt: Date | null;
  endAt: Date | null;
} | null {
  const mode = body.mode ?? "all";
  const now = new Date();

  if (mode === "all") {
    return { mode, startAt: null, endAt: null };
  }

  if (mode === "hours") {
    const hours = Number(body.hours);
    if (!Number.isFinite(hours) || hours <= 0 || hours > 24 * 365) return null;
    return {
      mode,
      startAt: new Date(now.getTime() - hours * 3_600_000),
      endAt: now
    };
  }

  if (mode === "days") {
    const days = Number(body.days);
    if (!Number.isFinite(days) || days <= 0 || days > 3650) return null;
    return {
      mode,
      startAt: new Date(now.getTime() - days * 86_400_000),
      endAt: now
    };
  }

  if (mode === "range") {
    const startAt = parseDate(body.startAt);
    const endAt = parseDate(body.endAt);
    if (!startAt || !endAt || startAt >= endAt) return null;
    return { mode, startAt, endAt };
  }

  if (mode === "before") {
    const beforeAt = parseDate(body.beforeAt);
    if (!beforeAt) return null;
    return { mode, startAt: null, endAt: beforeAt };
  }

  return null;
}

export async function cleanupRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/cleanup/channels", async (request, reply) => {
    const staff = await authenticateStaff(request.headers.authorization, "cleanup.view", reply);
    if (!staff) {
      return reply.code(401).send({ success: false, error: "UNAUTHORIZED" });
    }

    const guildId = await requireMainGuild(reply);
    if (!guildId) return;

    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const result = await database.query(
      `
        SELECT *
        FROM ${schema}.cleanup_channels
        WHERE guild_id = $1
        ORDER BY enabled DESC, next_run_at ASC, channel_id ASC
      `,
      [guildId]
    );

    return {
      success: true,
      data: (result.rows as CleanupChannelRow[]).map(serializeChannel),
      timestamp: new Date().toISOString()
    };
  });

  app.post<{ Body: CleanupChannelBody }>(
    "/api/cleanup/channels/bulk",
    async (request, reply) => {
      const staff = await authenticateStaff(request.headers.authorization, "cleanup.configure", reply);
      if (!staff) {
        return reply.code(401).send({ success: false, error: "UNAUTHORIZED" });
      }

      const guildId = await requireMainGuild(reply);
      if (!guildId) return;

      const items = Array.isArray(request.body?.items) ? request.body.items : [];
      if (items.length === 0 || items.length > 100) {
        return reply.code(400).send({
          success: false,
          error: "INVALID_CHANNELS",
          message: "Debes seleccionar entre 1 y 100 canales."
        });
      }

      const normalized = items.map((item) => ({
        channelId: String(item.channelId ?? "").trim(),
        intervalHours: Math.floor(Number(item.intervalHours)),
        nextRunAt: parseDate(item.nextRunAt),
        enabled: item.enabled !== false
      }));

      if (
        normalized.some(
          (item) =>
            !isSnowflake(item.channelId) ||
            !Number.isInteger(item.intervalHours) ||
            item.intervalHours < 1 ||
            item.intervalHours > 8760 ||
            !item.nextRunAt
        )
      ) {
        return reply.code(400).send({
          success: false,
          error: "INVALID_CONFIGURATION",
          message: "Revisa los canales, el intervalo y la próxima hora de limpieza."
        });
      }

      const validation = await validateMessageChannels(
        guildId,
        normalized.map((item) => item.channelId)
      );

      if (!validation.valid) {
        return reply.code(400).send({
          success: false,
          error: "CHANNEL_NOT_AVAILABLE",
          message: "Uno o más canales no admiten limpieza de mensajes.",
          channels: validation.missing
        });
      }

      const database = getDatabasePool();
      const schema = schemaIdentifier();
      const client = await database.connect();

      try {
        await client.query("BEGIN");
        const rows: CleanupChannelRow[] = [];

        for (const item of normalized) {
          const result = await client.query(
            `
              INSERT INTO ${schema}.cleanup_channels (
                guild_id,
                channel_id,
                interval_hours,
                enabled,
                next_run_at,
                created_by,
                updated_at
              )
              VALUES ($1, $2, $3, $4, $5, $6, NOW())
              ON CONFLICT (guild_id, channel_id)
              DO UPDATE SET
                interval_hours = EXCLUDED.interval_hours,
                enabled = EXCLUDED.enabled,
                next_run_at = EXCLUDED.next_run_at,
                updated_at = NOW()
              RETURNING *
            `,
            [
              guildId,
              item.channelId,
              item.intervalHours,
              item.enabled,
              item.nextRunAt,
              staff.user_id
            ]
          );

          rows.push(result.rows[0] as CleanupChannelRow);
        }

        await client.query("COMMIT");

        await addAuditLog({
          guildId,
          actorId: staff.user_id,
          action: "cleanup_channels_configured",
          targetType: "cleanup",
          metadata: { channelCount: rows.length }
        });

        return reply.code(201).send({
          success: true,
          data: rows.map(serializeChannel),
          timestamp: new Date().toISOString()
        });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
  );

  app.patch<{ Body: CleanupChannelPatchBody }>(
    "/api/cleanup/channels/bulk",
    async (request, reply) => {
      const staff = await authenticateStaff(request.headers.authorization, "cleanup.configure", reply);
      if (!staff) {
        return reply.code(401).send({ success: false, error: "UNAUTHORIZED" });
      }

      const guildId = await requireMainGuild(reply);
      if (!guildId) return;

      const channelIds = normalizeChannelIds(request.body?.channelIds);
      if (channelIds.length === 0 || channelIds.length > 100) {
        return reply.code(400).send({
          success: false,
          error: "INVALID_CHANNELS",
          message: "Debes seleccionar al menos un canal."
        });
      }

      const updates: string[] = [];
      const values: unknown[] = [guildId, channelIds];

      if (request.body.intervalHours !== undefined) {
        const intervalHours = Math.floor(Number(request.body.intervalHours));
        if (!Number.isInteger(intervalHours) || intervalHours < 1 || intervalHours > 8760) {
          return reply.code(400).send({
            success: false,
            error: "INVALID_INTERVAL",
            message: "El intervalo debe estar entre 1 y 8760 horas."
          });
        }
        values.push(intervalHours);
        updates.push(`interval_hours = $${values.length}`);
      }

      if (request.body.nextRunAt !== undefined) {
        const nextRunAt = parseDate(request.body.nextRunAt);
        if (!nextRunAt) {
          return reply.code(400).send({
            success: false,
            error: "INVALID_NEXT_RUN",
            message: "La hora de la próxima limpieza no es válida."
          });
        }
        values.push(nextRunAt);
        updates.push(`next_run_at = $${values.length}`);
      }

      if (request.body.enabled !== undefined) {
        values.push(Boolean(request.body.enabled));
        updates.push(`enabled = $${values.length}`);
      }

      if (updates.length === 0) {
        return reply.code(400).send({
          success: false,
          error: "NO_CHANGES",
          message: "No hay cambios para aplicar."
        });
      }

      const database = getDatabasePool();
      const schema = schemaIdentifier();
      const result = await database.query(
        `
          UPDATE ${schema}.cleanup_channels
          SET ${updates.join(", ")}, updated_at = NOW()
          WHERE guild_id = $1
            AND channel_id = ANY($2::BIGINT[])
          RETURNING *
        `,
        values
      );

      await addAuditLog({
        guildId,
        actorId: staff.user_id,
        action: "cleanup_channels_updated",
        targetType: "cleanup",
        metadata: { channelCount: result.rowCount ?? 0 }
      });

      return {
        success: true,
        data: (result.rows as CleanupChannelRow[]).map(serializeChannel),
        timestamp: new Date().toISOString()
      };
    }
  );

  app.delete<{ Body: CleanupChannelDeleteBody }>(
    "/api/cleanup/channels/bulk",
    async (request, reply) => {
      const staff = await authenticateStaff(request.headers.authorization, "cleanup.configure", reply);
      if (!staff) {
        return reply.code(401).send({ success: false, error: "UNAUTHORIZED" });
      }

      const guildId = await requireMainGuild(reply);
      if (!guildId) return;

      const channelIds = normalizeChannelIds(request.body?.channelIds);
      if (channelIds.length === 0) {
        return reply.code(400).send({
          success: false,
          error: "INVALID_CHANNELS",
          message: "Debes seleccionar al menos un canal."
        });
      }

      const database = getDatabasePool();
      const schema = schemaIdentifier();
      const result = await database.query(
        `
          DELETE FROM ${schema}.cleanup_channels
          WHERE guild_id = $1
            AND channel_id = ANY($2::BIGINT[])
        `,
        [guildId, channelIds]
      );

      await addAuditLog({
        guildId,
        actorId: staff.user_id,
        action: "cleanup_channels_removed",
        targetType: "cleanup",
        metadata: { channelCount: result.rowCount ?? 0 }
      });

      return {
        success: true,
        deleted: result.rowCount ?? 0,
        timestamp: new Date().toISOString()
      };
    }
  );

  app.post<{ Body: CreateCleanupActionBody }>(
    "/api/cleanup/actions",
    async (request, reply) => {
      const staff = await authenticateStaff(request.headers.authorization, "cleanup.run", reply);
      if (!staff) {
        return reply.code(401).send({ success: false, error: "UNAUTHORIZED" });
      }

      const guildId = await requireMainGuild(reply);
      if (!guildId) return;

      const channelIds = normalizeChannelIds(request.body?.channelIds);
      if (channelIds.length === 0 || channelIds.length > 100) {
        return reply.code(400).send({
          success: false,
          error: "INVALID_CHANNELS",
          message: "Selecciona entre 1 y 100 canales."
        });
      }

      const validation = await validateMessageChannels(guildId, channelIds);
      if (!validation.valid) {
        return reply.code(400).send({
          success: false,
          error: "CHANNEL_NOT_AVAILABLE",
          message: "Uno o más canales no admiten limpieza de mensajes.",
          channels: validation.missing
        });
      }

      const operation: CleanupOperation =
        request.body?.operation === "preview" ? "preview" : "delete";
      const window = resolveActionWindow(request.body ?? {});
      if (!window) {
        return reply.code(400).send({
          success: false,
          error: "INVALID_RANGE",
          message: "El rango de tiempo seleccionado no es válido."
        });
      }

      const preservePinned = request.body?.preservePinned !== false;
      const database = getDatabasePool();
      const schema = schemaIdentifier();
      const client = await database.connect();

      try {
        await client.query("BEGIN");
        const rows: CleanupActionRow[] = [];

        for (const channelId of channelIds) {
          const result = await client.query(
            `
              INSERT INTO ${schema}.cleanup_actions (
                guild_id,
                actor_id,
                channel_id,
                source,
                operation,
                mode,
                start_at,
                end_at,
                preserve_pinned,
                status,
                created_at,
                updated_at
              )
              VALUES (
                $1, $2, $3, 'manual', $4, $5, $6, $7, $8,
                'pending', NOW(), NOW()
              )
              RETURNING *
            `,
            [
              guildId,
              staff.user_id,
              channelId,
              operation,
              window.mode,
              window.startAt,
              window.endAt,
              preservePinned
            ]
          );
          rows.push(result.rows[0] as CleanupActionRow);
        }

        await client.query("COMMIT");

        await addAuditLog({
          guildId,
          actorId: staff.user_id,
          action: operation === "preview" ? "cleanup_preview_requested" : "cleanup_requested",
          targetType: "cleanup",
          metadata: {
            channelCount: rows.length,
            mode: window.mode,
            startAt: window.startAt?.toISOString() ?? null,
            endAt: window.endAt?.toISOString() ?? null,
            preservePinned
          }
        });

        return reply.code(201).send({
          success: true,
          data: rows.map(serializeAction),
          timestamp: new Date().toISOString()
        });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
  );

  app.get<{ Querystring: CleanupListQuery }>(
    "/api/cleanup/actions",
    async (request, reply) => {
      const staff = await authenticateStaff(request.headers.authorization, "cleanup.view", reply);
      if (!staff) {
        return reply.code(401).send({ success: false, error: "UNAUTHORIZED" });
      }

      const guildId = await requireMainGuild(reply);
      if (!guildId) return;

      const limit = Math.min(200, Math.max(1, Number.parseInt(request.query.limit ?? "80", 10) || 80));
      const database = getDatabasePool();
      const schema = schemaIdentifier();
      const result = await database.query(
        `
          SELECT *
          FROM ${schema}.cleanup_actions
          WHERE guild_id = $1
          ORDER BY created_at DESC
          LIMIT $2
        `,
        [guildId, limit]
      );

      return {
        success: true,
        data: (result.rows as CleanupActionRow[]).map(serializeAction),
        timestamp: new Date().toISOString()
      };
    }
  );

  app.get<{ Params: CleanupActionParams }>(
    "/api/cleanup/actions/:id",
    async (request, reply) => {
      const staff = await authenticateStaff(request.headers.authorization, "cleanup.view", reply);
      if (!staff) {
        return reply.code(401).send({ success: false, error: "UNAUTHORIZED" });
      }

      if (!isActionId(request.params.id)) {
        return reply.code(400).send({ success: false, error: "INVALID_ACTION_ID" });
      }

      const guildId = await requireMainGuild(reply);
      if (!guildId) return;

      const database = getDatabasePool();
      const schema = schemaIdentifier();
      const result = await database.query(
        `SELECT * FROM ${schema}.cleanup_actions WHERE id = $1 AND guild_id = $2 LIMIT 1`,
        [request.params.id, guildId]
      );

      if (!result.rows[0]) {
        return reply.code(404).send({ success: false, error: "CLEANUP_ACTION_NOT_FOUND" });
      }

      return {
        success: true,
        data: serializeAction(result.rows[0] as CleanupActionRow),
        timestamp: new Date().toISOString()
      };
    }
  );

  app.post<{ Querystring: PendingQuery }>(
    "/api/bot/cleanup/schedules/enqueue-due",
    async (request, reply) => {
      if (!authorizeBot(request.headers.authorization)) {
        return reply.code(401).send({ success: false, error: "UNAUTHORIZED" });
      }

      const guildId = request.query.guildId?.trim();
      if (!guildId || !isSnowflake(guildId) || !(await isGuildWhitelisted(guildId))) {
        return reply.code(400).send({ success: false, error: "INVALID_GUILD_ID" });
      }

      const database = getDatabasePool();
      const schema = schemaIdentifier();
      const client = await database.connect();

      try {
        await client.query("BEGIN");
        const dueResult = await client.query(
          `
            SELECT *
            FROM ${schema}.cleanup_channels
            WHERE guild_id = $1
              AND enabled = TRUE
              AND next_run_at <= NOW()
              AND NOT EXISTS (
                SELECT 1
                FROM ${schema}.cleanup_actions action
                WHERE action.guild_id = ${schema}.cleanup_channels.guild_id
                  AND action.channel_id = ${schema}.cleanup_channels.channel_id
                  AND action.source = 'automatic'
                  AND action.status IN ('pending', 'processing')
              )
            ORDER BY next_run_at ASC
            LIMIT 25
            FOR UPDATE SKIP LOCKED
          `,
          [guildId]
        );

        const actions: CleanupActionRow[] = [];

        for (const row of dueResult.rows as CleanupChannelRow[]) {
          const actionResult = await client.query(
            `
              INSERT INTO ${schema}.cleanup_actions (
                guild_id, actor_id, channel_id, source, operation, mode,
                start_at, end_at, preserve_pinned, status, created_at, updated_at
              )
              VALUES ($1, NULL, $2, 'automatic', 'delete', 'all', NULL, NULL, TRUE, 'pending', NOW(), NOW())
              RETURNING *
            `,
            [guildId, row.channel_id]
          );

          actions.push(actionResult.rows[0] as CleanupActionRow);

          const intervalMs = Math.max(1, row.interval_hours) * 3_600_000;
          let next = new Date(row.next_run_at).getTime();
          const now = Date.now();
          while (next <= now) next += intervalMs;

          await client.query(
            `
              UPDATE ${schema}.cleanup_channels
              SET next_run_at = $3, updated_at = NOW()
              WHERE guild_id = $1 AND channel_id = $2
            `,
            [guildId, row.channel_id, new Date(next)]
          );
        }

        await client.query("COMMIT");

        return {
          success: true,
          data: actions.map(serializeAction),
          timestamp: new Date().toISOString()
        };
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
  );

  app.get<{ Querystring: PendingQuery }>(
    "/api/bot/cleanup/actions/pending",
    async (request, reply) => {
      if (!authorizeBot(request.headers.authorization)) {
        return reply.code(401).send({ success: false, error: "UNAUTHORIZED" });
      }

      const guildId = request.query.guildId?.trim();
      if (!guildId || !isSnowflake(guildId) || !(await isGuildWhitelisted(guildId))) {
        return reply.code(400).send({ success: false, error: "INVALID_GUILD_ID" });
      }

      const database = getDatabasePool();
      const schema = schemaIdentifier();
      const result = await database.query(
        `
          SELECT * FROM ${schema}.cleanup_actions
          WHERE guild_id = $1 AND status = 'pending'
          ORDER BY created_at ASC
          LIMIT 10
        `,
        [guildId]
      );

      return {
        success: true,
        data: (result.rows as CleanupActionRow[]).map(serializeAction),
        timestamp: new Date().toISOString()
      };
    }
  );

  app.post<{ Params: CleanupActionParams }>(
    "/api/bot/cleanup/actions/:id/processing",
    async (request, reply) => {
      if (!authorizeBot(request.headers.authorization)) {
        return reply.code(401).send({ success: false, error: "UNAUTHORIZED" });
      }
      if (!isActionId(request.params.id)) {
        return reply.code(400).send({ success: false, error: "INVALID_ACTION_ID" });
      }

      const database = getDatabasePool();
      const schema = schemaIdentifier();
      const result = await database.query(
        `
          UPDATE ${schema}.cleanup_actions
          SET status = 'processing', started_at = COALESCE(started_at, NOW()), updated_at = NOW()
          WHERE id = $1 AND status = 'pending'
          RETURNING *
        `,
        [request.params.id]
      );

      if (!result.rows[0]) {
        return reply.code(409).send({ success: false, error: "ACTION_NOT_PENDING" });
      }

      return { success: true, data: serializeAction(result.rows[0] as CleanupActionRow) };
    }
  );

  app.post<{ Params: CleanupActionParams; Body: ProgressBody }>(
    "/api/bot/cleanup/actions/:id/progress",
    async (request, reply) => {
      if (!authorizeBot(request.headers.authorization)) {
        return reply.code(401).send({ success: false, error: "UNAUTHORIZED" });
      }

      const deletedCount = Math.max(0, Math.floor(Number(request.body?.deletedCount) || 0));
      const scannedCount = Math.max(0, Math.floor(Number(request.body?.scannedCount) || 0));
      const database = getDatabasePool();
      const schema = schemaIdentifier();
      const result = await database.query(
        `
          UPDATE ${schema}.cleanup_actions
          SET scanned_count = $2, deleted_count = $3, updated_at = NOW()
          WHERE id = $1 AND status = 'processing'
          RETURNING *
        `,
        [request.params.id, scannedCount, deletedCount]
      );

      if (!result.rows[0]) {
        return reply.code(409).send({ success: false, error: "ACTION_NOT_PROCESSING" });
      }

      return { success: true, data: serializeAction(result.rows[0] as CleanupActionRow) };
    }
  );

  app.post<{ Params: CleanupActionParams; Body: CompleteBody }>(
    "/api/bot/cleanup/actions/:id/completed",
    async (request, reply) => {
      if (!authorizeBot(request.headers.authorization)) {
        return reply.code(401).send({ success: false, error: "UNAUTHORIZED" });
      }

      const deletedCount = Math.max(0, Math.floor(Number(request.body?.deletedCount) || 0));
      const scannedCount = Math.max(0, Math.floor(Number(request.body?.scannedCount) || 0));
      const database = getDatabasePool();
      const schema = schemaIdentifier();
      const client = await database.connect();

      try {
        await client.query("BEGIN");
        const result = await client.query(
          `
            UPDATE ${schema}.cleanup_actions
            SET status = 'completed', scanned_count = $2, deleted_count = $3,
                error_message = NULL, completed_at = NOW(), updated_at = NOW()
            WHERE id = $1 AND status = 'processing'
            RETURNING *
          `,
          [request.params.id, scannedCount, deletedCount]
        );

        if (!result.rows[0]) {
          await client.query("ROLLBACK");
          return reply.code(409).send({ success: false, error: "ACTION_NOT_PROCESSING" });
        }

        const row = result.rows[0] as CleanupActionRow;
        if (row.operation === "delete") {
          await client.query(
            `
              UPDATE ${schema}.cleanup_channels
              SET last_clean_at = NOW(), last_deleted_count = $3, updated_at = NOW()
              WHERE guild_id = $1 AND channel_id = $2
            `,
            [row.guild_id, row.channel_id, deletedCount]
          );
        }

        await client.query("COMMIT");

        await addAuditLog({
          guildId: row.guild_id,
          actorId: row.actor_id,
          action: row.operation === "preview" ? "cleanup_preview_completed" : "cleanup_completed",
          targetType: "channel",
          targetId: row.channel_id,
          metadata: {
            source: row.source,
            mode: row.mode,
            scannedCount,
            deletedCount
          }
        });

        return { success: true, data: serializeAction(row) };
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
  );

  app.post<{ Params: CleanupActionParams; Body: FailedBody }>(
    "/api/bot/cleanup/actions/:id/failed",
    async (request, reply) => {
      if (!authorizeBot(request.headers.authorization)) {
        return reply.code(401).send({ success: false, error: "UNAUTHORIZED" });
      }

      const errorMessage = String(request.body?.error ?? "Error desconocido").slice(0, 1000);
      const database = getDatabasePool();
      const schema = schemaIdentifier();
      const result = await database.query(
        `
          UPDATE ${schema}.cleanup_actions
          SET status = 'failed', error_message = $2, completed_at = NOW(), updated_at = NOW()
          WHERE id = $1 AND status = 'processing'
          RETURNING *
        `,
        [request.params.id, errorMessage]
      );

      if (!result.rows[0]) {
        return reply.code(409).send({ success: false, error: "ACTION_NOT_PROCESSING" });
      }

      const row = result.rows[0] as CleanupActionRow;

      if (
        row.source === "automatic" &&
        (errorMessage.includes("ya no existe") || errorMessage.includes("no dispone de chat"))
      ) {
        await database.query(
          `DELETE FROM ${schema}.cleanup_channels WHERE guild_id = $1 AND channel_id = $2`,
          [row.guild_id, row.channel_id]
        );
      }

      await addAuditLog({
        guildId: row.guild_id,
        actorId: row.actor_id,
        action: "cleanup_failed",
        targetType: "channel",
        targetId: row.channel_id,
        metadata: { source: row.source, mode: row.mode, error: errorMessage }
      });

      return { success: true, data: serializeAction(row) };
    }
  );
}
