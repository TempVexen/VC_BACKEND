import type { FastifyInstance } from "fastify";

import {
  addAuditLog,
  addControlEvent,
  getDatabasePool,
  getDatabaseSchema,
  getTicketsDatabaseSchema
} from "@vexmod/database";

import { environment } from "../config/environment.js";
import { hasControlPermission } from "../services/controlPermissions.js";
import {
  authenticateControlSession,
  hasOwnerControlAccess,
  type ControlSessionContext
} from "../services/controlSession.js";

const KEY_PATTERN = /^[a-z0-9_-]{1,32}$/;

function schemaIdentifier(): string {
  const schema = getTicketsDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

function mainSchemaIdentifier(): string {
  const schema = getDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

function ticketAllowed(context: ControlSessionContext, staffRoleId: string): boolean {
  return hasOwnerControlAccess(context) || context.roleIds.includes(staffRoleId);
}

async function ticketPermission(
  context: ControlSessionContext,
  permission: Parameters<typeof hasControlPermission>[1]
): Promise<boolean> {
  return hasControlPermission(context, permission);
}

async function readTicketForStaff(
  ticketId: string,
  context: ControlSessionContext
): Promise<any | null> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const mainSchema = mainSchemaIdentifier();
  const result = await database.query(
    `
      SELECT t.*, gm.username, gm.display_name, gm.avatar_url
      FROM ${schema}.tickets t
      LEFT JOIN ${mainSchema}.guild_members gm
        ON gm.guild_id = t.guild_id AND gm.user_id = t.user_id
      WHERE t.guild_id = $1 AND t.ticket_id = $2
      LIMIT 1
    `,
    [environment.mainGuildId, ticketId]
  );
  const row = result.rows[0];
  if (!row || !ticketAllowed(context, String(row.staff_role_id))) return null;
  return row;
}

function mapTicket(row: any) {
  return {
    id: String(row.ticket_id),
    guildId: String(row.guild_id),
    userId: String(row.user_id),
    username: row.username ?? null,
    displayName: row.display_name ?? row.username ?? `Usuario ${row.user_id}`,
    avatarUrl: row.avatar_url ?? null,
    categoryKey: row.category_key,
    categoryName: row.category_name,
    staffRoleId: String(row.staff_role_id),
    channelId: row.channel_id ? String(row.channel_id) : null,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
    closedBy: row.closed_by ? String(row.closed_by) : null,
    closeOutcome: row.close_outcome,
    closeNote: row.close_note,
    staffResponseAt: row.staff_response_at
  };
}

function mapMessage(row: any) {
  return {
    id: String(row.id),
    ticketId: String(row.ticket_id),
    discordMessageId: row.discord_message_id ? String(row.discord_message_id) : null,
    authorId: row.author_id ? String(row.author_id) : null,
    authorName: row.author_name,
    avatarUrl: row.avatar_url,
    authorKind: row.author_kind,
    origin: row.origin,
    content: row.content,
    attachments: Array.isArray(row.attachments) ? row.attachments : [],
    replyToDiscordMessageId: row.reply_to_discord_message_id
      ? String(row.reply_to_discord_message_id)
      : null,
    createdAt: row.created_at
  };
}

async function ensureTicketSettings(actorId: string): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  await database.query(
    `
      INSERT INTO ${schema}.settings (guild_id, configured_by)
      VALUES ($1, $2)
      ON CONFLICT (guild_id) DO NOTHING
    `,
    [environment.mainGuildId, actorId]
  );
}

export async function ticketRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/tickets/summary", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.view"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.view" });

    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const all = hasOwnerControlAccess(context);
    const result = await database.query(
      `
        SELECT
          COUNT(*) FILTER (WHERE status = 'open')::INT AS open_count,
          COUNT(*) FILTER (WHERE status = 'open' AND staff_response_at IS NULL)::INT AS unanswered_count,
          COUNT(*) FILTER (WHERE status = 'open' AND staff_response_at IS NOT NULL)::INT AS in_progress_count,
          COUNT(*) FILTER (WHERE status = 'closed' AND closed_at >= CURRENT_DATE)::INT AS closed_today_count
        FROM ${schema}.tickets
        WHERE guild_id = $1
          AND ($2::BOOLEAN OR staff_role_id = ANY($3::BIGINT[]))
      `,
      [environment.mainGuildId, all, context.roleIds]
    );
    const row = result.rows[0] ?? {};
    return {
      success: true,
      data: {
        open: Number(row.open_count ?? 0),
        unanswered: Number(row.unanswered_count ?? 0),
        inProgress: Number(row.in_progress_count ?? 0),
        closedToday: Number(row.closed_today_count ?? 0)
      },
      timestamp: new Date().toISOString()
    };
  });

  app.get<{
    Querystring: { status?: string; search?: string; limit?: string };
  }>("/api/tickets", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.view"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.view" });

    const status = String(request.query.status ?? "all").trim();
    const search = String(request.query.search ?? "").trim();
    const limit = Math.max(1, Math.min(250, Number(request.query.limit ?? 100) || 100));
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const mainSchema = mainSchemaIdentifier();
    const all = hasOwnerControlAccess(context);
    const result = await database.query(
      `
        SELECT t.*, gm.username, gm.display_name, gm.avatar_url
        FROM ${schema}.tickets t
        LEFT JOIN ${mainSchema}.guild_members gm
          ON gm.guild_id = t.guild_id AND gm.user_id = t.user_id
        WHERE t.guild_id = $1
          AND ($2::BOOLEAN OR t.staff_role_id = ANY($3::BIGINT[]))
          AND ($4 = 'all' OR t.status = $4)
          AND (
            $5 = '' OR
            t.ticket_id::TEXT ILIKE '%' || $5 || '%' OR
            t.category_name ILIKE '%' || $5 || '%' OR
            COALESCE(gm.display_name, '') ILIKE '%' || $5 || '%' OR
            COALESCE(gm.username, '') ILIKE '%' || $5 || '%' OR
            t.user_id::TEXT ILIKE '%' || $5 || '%'
          )
        ORDER BY
          CASE WHEN t.status = 'open' THEN 0 ELSE 1 END,
          t.updated_at DESC
        LIMIT $6
      `,
      [environment.mainGuildId, all, context.roleIds, status, search, limit]
    );

    return { success: true, data: result.rows.map(mapTicket), timestamp: new Date().toISOString() };
  });

  app.get<{ Params: { id: string } }>("/api/tickets/:id/messages", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.view"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.view" });
    const ticket = await readTicketForStaff(request.params.id, context);
    if (!ticket) return reply.code(404).send({ success: false, error: "TICKET_NOT_FOUND" });

    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const result = await database.query(
      `
        SELECT * FROM ${schema}.messages
        WHERE ticket_id = $1
        ORDER BY created_at ASC, id ASC
        LIMIT 2000
      `,
      [request.params.id]
    );
    return {
      success: true,
      data: { ticket: mapTicket(ticket), messages: result.rows.map(mapMessage) },
      timestamp: new Date().toISOString()
    };
  });

  app.post<{
    Params: { id: string };
    Body: {
      content?: string;
      replyToDiscordMessageId?: string | null;
      attachments?: Array<{ filename?: string; contentType?: string; dataBase64?: string }>;
    };
  }>("/api/tickets/:id/messages", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.reply"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.reply" });
    const ticket = await readTicketForStaff(request.params.id, context);
    if (!ticket) return reply.code(404).send({ success: false, error: "TICKET_NOT_FOUND" });
    if (ticket.status !== "open") {
      return reply.code(409).send({ success: false, error: "TICKET_CLOSED", message: "El ticket ya está cerrado." });
    }

    const content = String(request.body?.content ?? "").trim().slice(0, 2000);
    const attachments = Array.isArray(request.body?.attachments) ? request.body.attachments.slice(0, 10) : [];
    if (!content && attachments.length === 0) {
      return reply.code(400).send({ success: false, error: "EMPTY_MESSAGE", message: "Escribe un mensaje o adjunta un archivo." });
    }
    let estimatedBytes = 0;
    const safeAttachments = attachments.map((item) => {
      const dataBase64 = String(item.dataBase64 ?? "");
      estimatedBytes += Math.floor(dataBase64.length * 0.75);
      return {
        filename: String(item.filename ?? "archivo").slice(0, 120),
        contentType: String(item.contentType ?? "application/octet-stream").slice(0, 120),
        dataBase64
      };
    });
    if (estimatedBytes > 8 * 1024 * 1024) {
      return reply.code(413).send({ success: false, error: "ATTACHMENTS_TOO_LARGE", message: "Los adjuntos superan 8 MB en total." });
    }

    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const action = await database.query<{ id: string }>(
      `
        INSERT INTO ${schema}.actions (
          guild_id, actor_id, action_type, ticket_id, payload
        ) VALUES ($1, $2, 'send_message', $3, $4::jsonb)
        RETURNING id::TEXT
      `,
      [
        environment.mainGuildId,
        context.userId,
        request.params.id,
        JSON.stringify({
          content,
          replyToDiscordMessageId: request.body?.replyToDiscordMessageId ?? null,
          attachments: safeAttachments,
          staff: {
            id: context.userId,
            username: context.username,
            displayName: context.displayName,
            avatarUrl: context.avatarUrl
          }
        })
      ]
    );
    await addControlEvent({
      guildId: environment.mainGuildId,
      topic: "tickets",
      entityId: request.params.id,
      eventType: "action_queued",
      payload: { actionId: action.rows[0]?.id, actionType: "send_message" }
    });
    return { success: true, data: { id: action.rows[0]?.id }, timestamp: new Date().toISOString() };
  });

  app.post<{
    Params: { id: string };
    Body: { outcome?: string; note?: string };
  }>("/api/tickets/:id/close", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.close"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.close" });
    const ticket = await readTicketForStaff(request.params.id, context);
    if (!ticket) return reply.code(404).send({ success: false, error: "TICKET_NOT_FOUND" });
    if (ticket.status !== "open") return reply.code(409).send({ success: false, error: "TICKET_CLOSED" });

    const outcome = String(request.body?.outcome ?? "resolved").trim().slice(0, 64);
    const note = String(request.body?.note ?? "").trim().slice(0, 1500);
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const action = await database.query<{ id: string }>(
      `
        INSERT INTO ${schema}.actions (
          guild_id, actor_id, action_type, ticket_id, payload
        ) VALUES ($1, $2, 'close_ticket', $3, $4::jsonb)
        RETURNING id::TEXT
      `,
      [environment.mainGuildId, context.userId, request.params.id, JSON.stringify({ outcome, note })]
    );
    return { success: true, data: { id: action.rows[0]?.id }, timestamp: new Date().toISOString() };
  });

  app.get<{ Params: { id: string } }>("/api/tickets/actions/:id", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.view"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.view" });
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const result = await database.query(
      `
        SELECT id::TEXT, action_type, ticket_id::TEXT, status, result, error_message,
               created_at, started_at, completed_at
        FROM ${schema}.actions
        WHERE guild_id = $1 AND id = $2 AND actor_id = $3
        LIMIT 1
      `,
      [environment.mainGuildId, request.params.id, context.userId]
    );
    if (!result.rows[0]) return reply.code(404).send({ success: false, error: "ACTION_NOT_FOUND" });
    return { success: true, data: result.rows[0], timestamp: new Date().toISOString() };
  });

  app.get("/api/tickets/config", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.view"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.view" });
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const [settingsResult, categoriesResult, panelResult, migrationResult] = await Promise.all([
      database.query(`SELECT * FROM ${schema}.settings WHERE guild_id = $1 LIMIT 1`, [environment.mainGuildId]),
      database.query(`SELECT * FROM ${schema}.categories WHERE guild_id = $1 ORDER BY created_at ASC`, [environment.mainGuildId]),
      database.query(`SELECT * FROM ${schema}.panel_config WHERE guild_id = $1 LIMIT 1`, [environment.mainGuildId]),
      database.query(`SELECT details, completed_at FROM ${schema}.migration_state WHERE migration_key='legacy_ticket_config_v1' LIMIT 1`)
    ]);
    const settings = settingsResult.rows[0];
    const panel = panelResult.rows[0];
    const canConfigure = await ticketPermission(context, "tickets.configure");
    return {
      success: true,
      data: {
        canConfigure,
        settings: {
          parentCategoryId: settings?.parent_category_id ? String(settings.parent_category_id) : null,
          panelChannelId: settings?.panel_channel_id ? String(settings.panel_channel_id) : null,
          panelMessageId: settings?.panel_message_id ? String(settings.panel_message_id) : null,
          logChannelId: settings?.log_channel_id ? String(settings.log_channel_id) : null,
          selectorDeleteAfterSeconds: Number(settings?.selector_delete_after_seconds ?? 120)
        },
        categories: categoriesResult.rows.map((row: any) => ({
          key: row.category_key,
          name: row.name,
          description: row.description,
          emoji: row.emoji,
          staffRoleId: String(row.staff_role_id),
          accessRoleId: row.access_role_id == null ? null : String(row.access_role_id)
        })),
        panelDesign: {
          preMessage: panel?.pre_message ?? "",
          title: panel?.embed_title ?? "VEXEN • CENTRO DE SOPORTE",
          description: panel?.embed_description ?? "Pulsa **Abrir ticket** para consultar las categorías de soporte disponibles para tu cuenta.",
          color: Number(panel?.embed_color ?? 5793266),
          authorText: panel?.author_text ?? "",
          footerText: panel?.footer_text ?? "VEXEN • Soporte privado y organizado",
          thumbnailUrl: panel?.thumbnail_url ?? "",
          imageUrl: panel?.image_url ?? "",
          buttonLabel: panel?.button_label ?? "Abrir ticket",
          buttonEmoji: panel?.button_emoji ?? "🎫",
          buttonStyle: panel?.button_style ?? "primary"
        },
        migration: migrationResult.rows[0] ? {
          completed: true,
          historyImported: Boolean(migrationResult.rows[0].details?.historyImported),
          completedAt: migrationResult.rows[0].completed_at
        } : { completed: false, historyImported: false, completedAt: null }
      },
      timestamp: new Date().toISOString()
    };
  });

  app.put<{
    Body: { parentCategoryId?: string | null; logChannelId?: string | null; selectorDeleteAfterSeconds?: number };
  }>("/api/tickets/config", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.configure"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.configure" });
    await ensureTicketSettings(context.userId);
    const parentCategoryId = request.body?.parentCategoryId ? String(request.body.parentCategoryId).trim() : null;
    const logChannelId = request.body?.logChannelId ? String(request.body.logChannelId).trim() : null;
    if ((parentCategoryId && !/^\d{16,20}$/.test(parentCategoryId)) || (logChannelId && !/^\d{16,20}$/.test(logChannelId))) {
      return reply.code(400).send({ success: false, error: "INVALID_TICKET_SETTINGS", message: "La categoría o el canal de logs no son válidos." });
    }
    const timeout = Math.max(15, Math.min(900, Number(request.body?.selectorDeleteAfterSeconds ?? 120) || 120));
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    await database.query(
      `
        UPDATE ${schema}.settings
        SET parent_category_id = $2,
            log_channel_id = $3,
            selector_delete_after_seconds = $4,
            configured_by = $5,
            updated_at = NOW()
        WHERE guild_id = $1
      `,
      [environment.mainGuildId, parentCategoryId, logChannelId, timeout, context.userId]
    );
    await addControlEvent({ guildId: environment.mainGuildId, topic: "tickets", eventType: "config_updated", payload: {} });
    return { success: true, timestamp: new Date().toISOString() };
  });

  app.post<{
    Body: { key?: string; name?: string; description?: string; emoji?: string | null; staffRoleId?: string; accessRoleId?: string | null };
  }>("/api/tickets/categories", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.configure"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.configure" });
    const key = String(request.body?.key ?? "").trim().toLowerCase();
    const name = String(request.body?.name ?? "").trim();
    const description = String(request.body?.description ?? "").trim();
    const staffRoleId = String(request.body?.staffRoleId ?? "").trim();
    const accessRoleId = request.body?.accessRoleId == null ? null : String(request.body.accessRoleId).trim();
    if (!KEY_PATTERN.test(key) || !name || !description || !/^\d{16,20}$/.test(staffRoleId) || (accessRoleId !== null && !/^\d{16,20}$/.test(accessRoleId))) {
      return reply.code(400).send({ success: false, error: "INVALID_CATEGORY", message: "Revisa clave, nombre, descripción, rol Staff y acceso mínimo." });
    }
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const existingCategory = await database.query(
      `SELECT 1 FROM ${schema}.categories WHERE guild_id=$1 AND category_key=$2 LIMIT 1`,
      [environment.mainGuildId, key]
    );
    if ((existingCategory.rowCount ?? 0) === 0) {
      const categoryCount = await database.query<{ count: number }>(
        `SELECT COUNT(*)::INT AS count FROM ${schema}.categories WHERE guild_id=$1`,
        [environment.mainGuildId]
      );
      if (Number(categoryCount.rows[0]?.count ?? 0) >= 25) {
        return reply.code(409).send({
          success: false,
          error: "TICKET_CATEGORY_LIMIT",
          message: "Discord permite un máximo de 25 categorías disponibles en el selector de tickets."
        });
      }
    }
    await database.query(
      `
        INSERT INTO ${schema}.categories (
          guild_id, category_key, name, description, emoji, staff_role_id, access_role_id, configured_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        ON CONFLICT (guild_id, category_key) DO UPDATE SET
          name = EXCLUDED.name,
          description = EXCLUDED.description,
          emoji = EXCLUDED.emoji,
          staff_role_id = EXCLUDED.staff_role_id,
          access_role_id = EXCLUDED.access_role_id,
          configured_by = EXCLUDED.configured_by,
          updated_at = NOW()
      `,
      [environment.mainGuildId, key, name.slice(0, 80), description.slice(0, 100), String(request.body?.emoji ?? "").trim().slice(0, 32) || null, staffRoleId, accessRoleId, context.userId]
    );
    await addControlEvent({ guildId: environment.mainGuildId, topic: "tickets", entityId: key, eventType: "category_updated", payload: {} });
    return { success: true, timestamp: new Date().toISOString() };
  });

  app.delete<{ Params: { key: string } }>("/api/tickets/categories/:key", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.configure"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.configure" });
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const active = await database.query(
      `SELECT 1 FROM ${schema}.tickets WHERE guild_id = $1 AND category_key = $2 AND status IN ('opening','open') LIMIT 1`,
      [environment.mainGuildId, request.params.key]
    );
    if ((active.rowCount ?? 0) > 0) {
      return reply.code(409).send({ success: false, error: "CATEGORY_HAS_ACTIVE_TICKETS", message: "La categoría todavía tiene tickets abiertos." });
    }
    await database.query(`DELETE FROM ${schema}.categories WHERE guild_id = $1 AND category_key = $2`, [environment.mainGuildId, request.params.key]);
    await addControlEvent({ guildId: environment.mainGuildId, topic: "tickets", entityId: request.params.key, eventType: "category_deleted", payload: {} });
    return { success: true, timestamp: new Date().toISOString() };
  });

  app.post<{ Body: { channelId?: string } }>("/api/tickets/panel", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.panel"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.panel" });
    const channelId = String(request.body?.channelId ?? "").trim();
    if (!/^\d{16,20}$/.test(channelId)) return reply.code(400).send({ success: false, error: "INVALID_CHANNEL" });
    await ensureTicketSettings(context.userId);
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const action = await database.query<{ id: string }>(
      `INSERT INTO ${schema}.actions (guild_id, actor_id, action_type, payload) VALUES ($1,$2,'publish_panel',$3::jsonb) RETURNING id::TEXT`,
      [environment.mainGuildId, context.userId, JSON.stringify({ channelId })]
    );
    return { success: true, data: { id: action.rows[0]?.id }, timestamp: new Date().toISOString() };
  });


  app.put<{
    Body: {
      preMessage?: string; title?: string; description?: string; color?: number;
      authorText?: string; footerText?: string; thumbnailUrl?: string; imageUrl?: string;
      buttonLabel?: string; buttonEmoji?: string; buttonStyle?: string;
    };
  }>("/api/tickets/panel-design", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.panel"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.panel" });
    const body = request.body ?? {};
    const style = ["primary","secondary","success","danger"].includes(String(body.buttonStyle)) ? String(body.buttonStyle) : "primary";
    const color = Math.max(0, Math.min(0xFFFFFF, Number(body.color ?? 5793266) || 5793266));
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    await database.query(
      `INSERT INTO ${schema}.panel_config (
         guild_id,pre_message,embed_title,embed_description,embed_color,author_text,footer_text,
         thumbnail_url,image_url,button_label,button_emoji,button_style,configured_by,updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())
       ON CONFLICT (guild_id) DO UPDATE SET
         pre_message=EXCLUDED.pre_message,embed_title=EXCLUDED.embed_title,
         embed_description=EXCLUDED.embed_description,embed_color=EXCLUDED.embed_color,
         author_text=EXCLUDED.author_text,footer_text=EXCLUDED.footer_text,
         thumbnail_url=EXCLUDED.thumbnail_url,image_url=EXCLUDED.image_url,
         button_label=EXCLUDED.button_label,button_emoji=EXCLUDED.button_emoji,
         button_style=EXCLUDED.button_style,configured_by=EXCLUDED.configured_by,updated_at=NOW()`,
      [environment.mainGuildId,String(body.preMessage ?? "").slice(0,2000),String(body.title ?? "VEXEN • CENTRO DE SOPORTE").slice(0,256),String(body.description ?? "").slice(0,4000),color,String(body.authorText ?? "").slice(0,256)||null,String(body.footerText ?? "").slice(0,2048)||null,String(body.thumbnailUrl ?? "").slice(0,2048)||null,String(body.imageUrl ?? "").slice(0,2048)||null,String(body.buttonLabel ?? "Abrir ticket").slice(0,80),String(body.buttonEmoji ?? "🎫").slice(0,32)||null,style,context.userId]
    );
    await addControlEvent({ guildId: environment.mainGuildId, topic: "tickets", eventType: "panel_design_updated", payload: {} });
    return { success: true, timestamp: new Date().toISOString() };
  });

  app.post<{ Body: { ids?: string[] } }>("/api/tickets/history/delete", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.history"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.history" });
    const ids = [...new Set((request.body?.ids ?? []).map(String).filter((id) => /^\d+$/.test(id)))].slice(0,250);
    if (ids.length === 0) return reply.code(400).send({ success: false, error: "NO_TICKETS_SELECTED", message: "Selecciona al menos un ticket." });
    const database = getDatabasePool(); const schema = schemaIdentifier();
    const active = await database.query(`SELECT ticket_id::TEXT FROM ${schema}.tickets WHERE guild_id=$1 AND ticket_id = ANY($2::BIGINT[]) AND status IN ('opening','open')`, [environment.mainGuildId, ids]);
    if ((active.rowCount ?? 0) > 0) return reply.code(409).send({ success: false, error: "ACTIVE_TICKET_SELECTED", message: "No puedes borrar del historial un ticket que sigue abierto." });
    const result = await database.query(`DELETE FROM ${schema}.tickets WHERE guild_id=$1 AND ticket_id = ANY($2::BIGINT[])`, [environment.mainGuildId, ids]);
    await addAuditLog({ guildId: environment.mainGuildId, actorId: context.userId, action: "ticket_history_deleted", targetType: "tickets", metadata: { ids, deleted: result.rowCount ?? 0 } });
    await addControlEvent({ guildId: environment.mainGuildId, topic: "tickets", eventType: "history_deleted", payload: { ids } });
    return { success: true, data: { deleted: result.rowCount ?? 0 }, timestamp: new Date().toISOString() };
  });

  app.post("/api/tickets/history/delete-last", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.history"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.history" });
    const database = getDatabasePool(); const schema = schemaIdentifier();
    const last = await database.query(`SELECT ticket_id::TEXT,status FROM ${schema}.tickets WHERE guild_id=$1 ORDER BY ticket_id DESC LIMIT 1`, [environment.mainGuildId]);
    const row = last.rows[0];
    if (!row) return { success: true, data: { deleted: 0, ticketId: null }, timestamp: new Date().toISOString() };
    if (["opening","open"].includes(String(row.status))) return reply.code(409).send({ success: false, error: "LAST_TICKET_ACTIVE", message: `El Ticket #${row.ticket_id} sigue abierto.` });
    await database.query(`DELETE FROM ${schema}.tickets WHERE guild_id=$1 AND ticket_id=$2`, [environment.mainGuildId, row.ticket_id]);
    const maxResult = await database.query(`SELECT COALESCE(MAX(ticket_id),0)::BIGINT AS max_id FROM ${schema}.tickets WHERE guild_id=$1`, [environment.mainGuildId]);
    const nextId = Number(maxResult.rows[0]?.max_id ?? 0) + 1;
    await database.query(`SELECT setval(pg_get_serial_sequence($1,'ticket_id'),$2,FALSE)`, [`${getTicketsDatabaseSchema()}.tickets`, nextId]);
    await addControlEvent({ guildId: environment.mainGuildId, topic: "tickets", eventType: "last_ticket_deleted", payload: { ticketId: row.ticket_id, nextId } });
    return { success: true, data: { deleted: 1, ticketId: String(row.ticket_id), nextId }, timestamp: new Date().toISOString() };
  });

  app.post("/api/tickets/history/delete-closed", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.history"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.history" });
    const database = getDatabasePool(); const schema = schemaIdentifier();
    const result = await database.query(`DELETE FROM ${schema}.tickets WHERE guild_id=$1 AND status IN ('closed','failed')`, [environment.mainGuildId]);
    await addControlEvent({ guildId: environment.mainGuildId, topic: "tickets", eventType: "closed_history_deleted", payload: { deleted: result.rowCount ?? 0 } });
    return { success: true, data: { deleted: result.rowCount ?? 0 }, timestamp: new Date().toISOString() };
  });


  app.post("/api/tickets/reset-counter", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.history"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.history" });
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const active = await database.query(
      `SELECT COUNT(*)::INT AS count FROM ${schema}.tickets WHERE guild_id=$1 AND status IN ('opening','open')`,
      [environment.mainGuildId]
    );
    if (Number(active.rows[0]?.count ?? 0) > 0) {
      return reply.code(409).send({
        success: false,
        error: "ACTIVE_TICKETS_EXIST",
        message: "Cierra todos los tickets abiertos antes de reiniciar el contador."
      });
    }
    const client = await database.connect();
    let deleted = 0;
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM ${schema}.actions WHERE guild_id=$1`, [environment.mainGuildId]);
      const deletedResult = await client.query(`DELETE FROM ${schema}.tickets WHERE guild_id=$1`, [environment.mainGuildId]);
      deleted = deletedResult.rowCount ?? 0;
      await client.query(
        `SELECT setval(pg_get_serial_sequence($1, 'ticket_id'), 1, FALSE)`,
        [`${getTicketsDatabaseSchema()}.tickets`]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    await addAuditLog({
      guildId: environment.mainGuildId,
      actorId: context.userId,
      action: "ticket_counter_reset",
      targetType: "tickets",
      metadata: { deleted }
    });
    await addControlEvent({
      guildId: environment.mainGuildId,
      topic: "tickets",
      eventType: "history_reset",
      payload: { deleted }
    });
    return { success: true, data: { deleted }, timestamp: new Date().toISOString() };
  });
  app.post<{ Body: { userId?: string } }>("/api/tickets/reset-user", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await ticketPermission(context, "tickets.history"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "tickets.history" });
    const userId = String(request.body?.userId ?? "").trim();
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const mainSchema = mainSchemaIdentifier();
    const result = await database.query(
      `
        UPDATE ${schema}.tickets t
        SET status = 'failed', updated_at = NOW()
        WHERE t.guild_id = $1
          AND t.user_id = $2
          AND t.status IN ('opening','open')
          AND (
            t.channel_id IS NULL OR NOT EXISTS (
              SELECT 1
              FROM ${mainSchema}.guild_channels gc
              WHERE gc.guild_id = t.guild_id
                AND gc.channel_id = t.channel_id
            )
          )
      `,
      [environment.mainGuildId, userId]
    );
    await addAuditLog({ guildId: environment.mainGuildId, actorId: context.userId, action: "ticket_orphan_reset", targetType: "user", targetId: userId, metadata: { changed: result.rowCount ?? 0 } });
    return { success: true, data: { changed: result.rowCount ?? 0 }, timestamp: new Date().toISOString() };
  });
}
