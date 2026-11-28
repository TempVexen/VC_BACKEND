import type { FastifyInstance } from "fastify";

import {
  addControlEvent,
  getDatabasePool,
  getDatabaseSchema,
  getVerificationDatabaseSchema
} from "@vexmod/database";

import { environment } from "../config/environment.js";
import { hasControlPermission } from "../services/controlPermissions.js";
import {
  authenticateControlSession,
  type ControlSessionContext
} from "../services/controlSession.js";

function schemaIdentifier(): string {
  const schema = getVerificationDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

function mainSchemaIdentifier(): string {
  const schema = getDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

async function verificationPermission(
  context: ControlSessionContext,
  permission: Parameters<typeof hasControlPermission>[1]
): Promise<boolean> {
  return hasControlPermission(context, permission);
}

export async function verificationRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/verification/summary", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await verificationPermission(context, "verification.view"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "verification.view" });
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const result = await database.query(
      `
        SELECT
          COUNT(*) FILTER (WHERE status='success' AND created_at >= CURRENT_DATE)::INT AS verified_today,
          COUNT(*) FILTER (WHERE status='failed' AND created_at >= CURRENT_DATE)::INT AS failed_today,
          COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::INT AS last_24h
        FROM ${schema}.events
        WHERE guild_id = $1
      `,
      [environment.mainGuildId]
    );
    const row = result.rows[0] ?? {};
    return {
      success: true,
      data: {
        verifiedToday: Number(row.verified_today ?? 0),
        failedToday: Number(row.failed_today ?? 0),
        last24h: Number(row.last_24h ?? 0)
      },
      timestamp: new Date().toISOString()
    };
  });

  app.get<{ Querystring: { limit?: string } }>("/api/verification/events", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await verificationPermission(context, "verification.view"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "verification.view" });
    const limit = Math.max(1, Math.min(500, Number(request.query.limit ?? 100) || 100));
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const result = await database.query(
      `
        SELECT id::TEXT, user_id::TEXT, username, display_name, avatar_url, status, source,
               actor_id::TEXT, chosen_role_ids::TEXT[], assigned_role_ids::TEXT[], failed_role_ids::TEXT[],
               reason, forced, created_at
        FROM ${schema}.events
        WHERE guild_id = $1
        ORDER BY created_at DESC
        LIMIT $2
      `,
      [environment.mainGuildId, limit]
    );
    return {
      success: true,
      data: result.rows.map((row: any) => ({
        id: row.id,
        userId: row.user_id,
        username: row.username,
        displayName: row.display_name,
        avatarUrl: row.avatar_url,
        status: row.status,
        source: row.source,
        actorId: row.actor_id,
        chosenRoleIds: row.chosen_role_ids ?? [],
        assignedRoleIds: row.assigned_role_ids ?? [],
        failedRoleIds: row.failed_role_ids ?? [],
        reason: row.reason,
        forced: Boolean(row.forced),
        createdAt: row.created_at
      })),
      timestamp: new Date().toISOString()
    };
  });

  app.get("/api/verification/config", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await verificationPermission(context, "verification.view"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "verification.view" });
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const [settings, transfers, extras, additional, panelResult] = await Promise.all([
      database.query(`SELECT * FROM ${schema}.settings WHERE guild_id=$1 LIMIT 1`, [environment.mainGuildId]),
      database.query(`SELECT * FROM ${schema}.role_transfers WHERE guild_id=$1 ORDER BY created_at ASC`, [environment.mainGuildId]),
      database.query(`SELECT * FROM ${schema}.role_transfer_extras WHERE guild_id=$1 ORDER BY created_at ASC`, [environment.mainGuildId]),
      database.query(`SELECT * FROM ${schema}.additional_roles WHERE guild_id=$1 ORDER BY created_at ASC`, [environment.mainGuildId]),
      database.query(`SELECT * FROM ${schema}.panel_config WHERE guild_id=$1 LIMIT 1`, [environment.mainGuildId])
    ]);
    const extraMap = new Map<string, string[]>();
    for (const row of extras.rows as any[]) {
      const key = String(row.onboarding_role_id);
      const values = extraMap.get(key) ?? [];
      values.push(String(row.extra_role_id));
      extraMap.set(key, values);
    }
    const setting = settings.rows[0];
    const panel = panelResult.rows[0];
    const canConfigure = await verificationPermission(context, "verification.configure");
    return {
      success: true,
      data: {
        canConfigure,
        settings: {
          logChannelId: setting?.verification_log_channel_id ? String(setting.verification_log_channel_id) : null,
          panelChannelId: setting?.panel_channel_id ? String(setting.panel_channel_id) : null,
          panelMessageId: setting?.panel_message_id ? String(setting.panel_message_id) : null
        },
        transfers: transfers.rows.map((row: any) => ({
          onboardingRoleId: String(row.onboarding_role_id),
          verifiedRoleId: String(row.verified_role_id),
          name: row.name,
          extraRoleIds: extraMap.get(String(row.onboarding_role_id)) ?? []
        })),
        additionalRoleIds: additional.rows.map((row: any) => String(row.role_id)),
        panelDesign: {
          preMessage: panel?.pre_message ?? "",
          title: panel?.embed_title ?? "VEXEN • CENTRO DE VERIFICACIÓN",
          description: panel?.embed_description ?? "Completa tu acceso a VEXEN pulsando el botón **Verificar**.",
          color: Number(panel?.embed_color ?? 5793266),
          authorText: panel?.author_text ?? "",
          footerText: panel?.footer_text ?? "VEXEN • Seguridad, confianza y comunidad",
          thumbnailUrl: panel?.thumbnail_url ?? "",
          imageUrl: panel?.image_url ?? "",
          buttonLabel: panel?.button_label ?? "Verificar",
          buttonEmoji: panel?.button_emoji ?? "✅",
          buttonStyle: panel?.button_style ?? "success"
        }
      },
      timestamp: new Date().toISOString()
    };
  });

  app.put<{ Body: { logChannelId?: string | null } }>("/api/verification/config", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await verificationPermission(context, "verification.configure"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "verification.configure" });
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    await database.query(
      `
        INSERT INTO ${schema}.settings (
          guild_id, verification_log_channel_id, configured_by, updated_at
        ) VALUES ($1,$2,$3,NOW())
        ON CONFLICT (guild_id) DO UPDATE SET
          verification_log_channel_id=EXCLUDED.verification_log_channel_id,
          configured_by=EXCLUDED.configured_by,
          updated_at=NOW()
      `,
      [environment.mainGuildId, request.body?.logChannelId || null, context.userId]
    );
    await addControlEvent({ guildId: environment.mainGuildId, topic: "verification", eventType: "config_updated", payload: {} });
    return { success: true, timestamp: new Date().toISOString() };
  });

  app.post<{
    Body: { onboardingRoleId?: string; verifiedRoleId?: string; name?: string; extraRoleIds?: string[] };
  }>("/api/verification/transfers", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await verificationPermission(context, "verification.configure"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "verification.configure" });
    const onboardingRoleId = String(request.body?.onboardingRoleId ?? "").trim();
    const verifiedRoleId = String(request.body?.verifiedRoleId ?? "").trim();
    const name = (String(request.body?.name ?? "").trim() || `${onboardingRoleId} → ${verifiedRoleId}`).slice(0, 64);
    const extraRoleIds = [...new Set((request.body?.extraRoleIds ?? []).map(String))].filter((value) => /^\d{16,20}$/.test(value));
    if (!/^\d{16,20}$/.test(onboardingRoleId) || !/^\d{16,20}$/.test(verifiedRoleId) || onboardingRoleId === verifiedRoleId) {
      return reply.code(400).send({ success: false, error: "INVALID_TRANSFER" });
    }
    if (extraRoleIds.some((roleId) => roleId === onboardingRoleId || roleId === verifiedRoleId)) {
      return reply.code(400).send({ success: false, error: "INVALID_EXTRA_ROLE" });
    }
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const client = await database.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `
          INSERT INTO ${schema}.role_transfers (
            guild_id,onboarding_role_id,verified_role_id,name,configured_by,updated_at
          ) VALUES ($1,$2,$3,$4,$5,NOW())
          ON CONFLICT (guild_id,onboarding_role_id) DO UPDATE SET
            verified_role_id=EXCLUDED.verified_role_id,
            name=EXCLUDED.name,
            configured_by=EXCLUDED.configured_by,
            updated_at=NOW()
        `,
        [environment.mainGuildId, onboardingRoleId, verifiedRoleId, name, context.userId]
      );
      await client.query(
        `DELETE FROM ${schema}.role_transfer_extras WHERE guild_id=$1 AND onboarding_role_id=$2`,
        [environment.mainGuildId, onboardingRoleId]
      );
      for (const roleId of extraRoleIds) {
        await client.query(
          `INSERT INTO ${schema}.role_transfer_extras (guild_id,onboarding_role_id,extra_role_id,configured_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
          [environment.mainGuildId, onboardingRoleId, roleId, context.userId]
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    await addControlEvent({ guildId: environment.mainGuildId, topic: "verification", entityId: onboardingRoleId, eventType: "transfer_updated", payload: {} });
    return { success: true, timestamp: new Date().toISOString() };
  });

  app.delete<{ Params: { onboardingRoleId: string } }>("/api/verification/transfers/:onboardingRoleId", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await verificationPermission(context, "verification.configure"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "verification.configure" });
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    await database.query(
      `DELETE FROM ${schema}.role_transfers WHERE guild_id=$1 AND onboarding_role_id=$2`,
      [environment.mainGuildId, request.params.onboardingRoleId]
    );
    await addControlEvent({ guildId: environment.mainGuildId, topic: "verification", entityId: request.params.onboardingRoleId, eventType: "transfer_deleted", payload: {} });
    return { success: true, timestamp: new Date().toISOString() };
  });

  app.put<{ Body: { roleIds?: string[] } }>("/api/verification/additional-roles", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await verificationPermission(context, "verification.configure"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "verification.configure" });
    const roleIds = [...new Set((request.body?.roleIds ?? []).map(String))].filter((value) => /^\d{16,20}$/.test(value));
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const client = await database.connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM ${schema}.additional_roles WHERE guild_id=$1`, [environment.mainGuildId]);
      for (const roleId of roleIds) {
        await client.query(
          `INSERT INTO ${schema}.additional_roles (guild_id,role_id,configured_by) VALUES ($1,$2,$3)`,
          [environment.mainGuildId, roleId, context.userId]
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    await addControlEvent({ guildId: environment.mainGuildId, topic: "verification", eventType: "additional_roles_updated", payload: { count: roleIds.length } });
    return { success: true, timestamp: new Date().toISOString() };
  });


  app.put<{
    Body: {
      preMessage?: string; title?: string; description?: string; color?: number;
      authorText?: string; footerText?: string; thumbnailUrl?: string; imageUrl?: string;
      buttonLabel?: string; buttonEmoji?: string; buttonStyle?: string;
    };
  }>("/api/verification/panel-design", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await verificationPermission(context, "verification.panel"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "verification.panel" });
    const body = request.body ?? {};
    const style = ["primary","secondary","success","danger"].includes(String(body.buttonStyle)) ? String(body.buttonStyle) : "success";
    const color = Math.max(0, Math.min(0xFFFFFF, Number(body.color ?? 5793266) || 5793266));
    const database = getDatabasePool(); const schema = schemaIdentifier();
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
      [environment.mainGuildId,String(body.preMessage ?? "").slice(0,2000),String(body.title ?? "VEXEN • CENTRO DE VERIFICACIÓN").slice(0,256),String(body.description ?? "").slice(0,4000),color,String(body.authorText ?? "").slice(0,256)||null,String(body.footerText ?? "").slice(0,2048)||null,String(body.thumbnailUrl ?? "").slice(0,2048)||null,String(body.imageUrl ?? "").slice(0,2048)||null,String(body.buttonLabel ?? "Verificar").slice(0,80),String(body.buttonEmoji ?? "✅").slice(0,32)||null,style,context.userId]
    );
    await addControlEvent({ guildId: environment.mainGuildId, topic: "verification", eventType: "panel_design_updated", payload: {} });
    return { success: true, timestamp: new Date().toISOString() };
  });

  app.get("/api/verification/direct-access", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await verificationPermission(context, "verification.view"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "verification.view" });
    const database = getDatabasePool(); const schema = schemaIdentifier(); const mainSchema = mainSchemaIdentifier();
    const result = await database.query(
      `SELECT d.user_id::TEXT,d.enabled,d.remove_onboarding_roles,d.configured_by::TEXT,d.created_at,d.updated_at,
              gm.username,gm.display_name,gm.avatar_url,
              COALESCE(array_agg(r.role_id::TEXT ORDER BY r.created_at) FILTER (WHERE r.role_id IS NOT NULL),ARRAY[]::TEXT[]) AS role_ids
       FROM ${schema}.direct_access d
       LEFT JOIN ${schema}.direct_access_roles r ON r.guild_id=d.guild_id AND r.user_id=d.user_id
       LEFT JOIN ${mainSchema}.guild_members gm ON gm.guild_id=d.guild_id AND gm.user_id=d.user_id
       WHERE d.guild_id=$1
       GROUP BY d.user_id,d.enabled,d.remove_onboarding_roles,d.configured_by,d.created_at,d.updated_at,gm.username,gm.display_name,gm.avatar_url
       ORDER BY COALESCE(gm.display_name,gm.username,d.user_id::TEXT) ASC`,
      [environment.mainGuildId]
    );
    return { success: true, data: result.rows.map((row: any) => ({
      userId: String(row.user_id), username: row.username ?? null, displayName: row.display_name ?? null,
      avatarUrl: row.avatar_url ?? null, roleIds: row.role_ids ?? [], enabled: Boolean(row.enabled),
      removeOnboardingRoles: Boolean(row.remove_onboarding_roles), configuredBy: row.configured_by ?? null,
      createdAt: row.created_at, updatedAt: row.updated_at
    })), timestamp: new Date().toISOString() };
  });

  app.post<{ Body: { userId?: string; roleIds?: string[]; enabled?: boolean; removeOnboardingRoles?: boolean } }>("/api/verification/direct-access", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await verificationPermission(context, "verification.direct_access"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "verification.direct_access" });
    const userId = String(request.body?.userId ?? "").trim();
    const roleIds = [...new Set((request.body?.roleIds ?? []).map(String))].filter((id) => /^\d{16,20}$/.test(id));
    if (!/^\d{16,20}$/.test(userId) || roleIds.length === 0) return reply.code(400).send({ success: false, error: "INVALID_DIRECT_ACCESS", message: "Selecciona un usuario y al menos un rol." });
    const database = getDatabasePool(); const schema = schemaIdentifier(); const client = await database.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO ${schema}.direct_access (guild_id,user_id,enabled,remove_onboarding_roles,configured_by,updated_at)
         VALUES ($1,$2,$3,$4,$5,NOW())
         ON CONFLICT (guild_id,user_id) DO UPDATE SET enabled=EXCLUDED.enabled,remove_onboarding_roles=EXCLUDED.remove_onboarding_roles,configured_by=EXCLUDED.configured_by,updated_at=NOW()`,
        [environment.mainGuildId,userId,request.body?.enabled !== false,request.body?.removeOnboardingRoles !== false,context.userId]
      );
      await client.query(`DELETE FROM ${schema}.direct_access_roles WHERE guild_id=$1 AND user_id=$2`, [environment.mainGuildId,userId]);
      for (const roleId of roleIds) await client.query(`INSERT INTO ${schema}.direct_access_roles (guild_id,user_id,role_id,configured_by) VALUES ($1,$2,$3,$4)`, [environment.mainGuildId,userId,roleId,context.userId]);
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
    await addControlEvent({ guildId: environment.mainGuildId, topic: "verification", entityId: userId, eventType: "direct_access_updated", payload: { roleIds } });
    return { success: true, timestamp: new Date().toISOString() };
  });

  app.delete<{ Params: { userId: string } }>("/api/verification/direct-access/:userId", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await verificationPermission(context, "verification.direct_access"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "verification.direct_access" });
    const database = getDatabasePool(); const schema = schemaIdentifier();
    const result = await database.query(`DELETE FROM ${schema}.direct_access WHERE guild_id=$1 AND user_id=$2`, [environment.mainGuildId,request.params.userId]);
    await addControlEvent({ guildId: environment.mainGuildId, topic: "verification", entityId: request.params.userId, eventType: "direct_access_deleted", payload: {} });
    return { success: true, data: { deleted: result.rowCount ?? 0 }, timestamp: new Date().toISOString() };
  });

  app.post<{ Params: { userId: string } }>("/api/verification/direct-access/:userId/apply", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await verificationPermission(context, "verification.direct_access"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "verification.direct_access" });
    const database = getDatabasePool(); const schema = schemaIdentifier();
    const action = await database.query<{ id: string }>(
      `INSERT INTO ${schema}.actions (guild_id,actor_id,action_type,payload) VALUES ($1,$2,'apply_direct_access',$3::jsonb) RETURNING id::TEXT`,
      [environment.mainGuildId,context.userId,JSON.stringify({ userId: request.params.userId })]
    );
    return { success: true, data: { id: action.rows[0]?.id }, timestamp: new Date().toISOString() };
  });

  app.post<{ Body: { channelId?: string } }>("/api/verification/panel", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await verificationPermission(context, "verification.panel"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "verification.panel" });
    const channelId = String(request.body?.channelId ?? "").trim();
    if (!/^\d{16,20}$/.test(channelId)) return reply.code(400).send({ success: false, error: "INVALID_CHANNEL" });
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const action = await database.query<{ id: string }>(
      `INSERT INTO ${schema}.actions (guild_id,actor_id,action_type,payload) VALUES ($1,$2,'publish_panel',$3::jsonb) RETURNING id::TEXT`,
      [environment.mainGuildId, context.userId, JSON.stringify({ channelId })]
    );
    return { success: true, data: { id: action.rows[0]?.id }, timestamp: new Date().toISOString() };
  });

  app.post<{
    Params: { userId: string };
    Body: { forced?: boolean; onboardingRoleId?: string | null };
  }>("/api/verification/users/:userId/run", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!/^\d{16,20}$/.test(request.params.userId)) return reply.code(400).send({ success: false, error: "INVALID_USER" });
    const forced = Boolean(request.body?.forced);
    const requiredPermission = forced ? "verification.force" : "verification.verify";
    if (!(await verificationPermission(context, requiredPermission))) {
      return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: requiredPermission });
    }
    const onboardingRoleId = request.body?.onboardingRoleId ? String(request.body.onboardingRoleId).trim() : null;
    if (forced && !onboardingRoleId) {
      return reply.code(400).send({ success: false, error: "FORCED_TRANSFER_REQUIRED", message: "Selecciona la transferencia que deseas forzar." });
    }
    if (onboardingRoleId && !/^\d{16,20}$/.test(onboardingRoleId)) {
      return reply.code(400).send({ success: false, error: "INVALID_TRANSFER_ROLE", message: "El rol de transferencia no es válido." });
    }
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const action = await database.query<{ id: string }>(
      `INSERT INTO ${schema}.actions (guild_id,actor_id,action_type,payload) VALUES ($1,$2,'verify_user',$3::jsonb) RETURNING id::TEXT`,
      [environment.mainGuildId, context.userId, JSON.stringify({
        userId: request.params.userId,
        forced,
        onboardingRoleId
      })]
    );
    return { success: true, data: { id: action.rows[0]?.id }, timestamp: new Date().toISOString() };
  });

  app.get<{ Params: { id: string } }>("/api/verification/actions/:id", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    if (!(await verificationPermission(context, "verification.view"))) return reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED", permission: "verification.view" });
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const result = await database.query(
      `SELECT id::TEXT,action_type,status,result,error_message,created_at,started_at,completed_at FROM ${schema}.actions WHERE guild_id=$1 AND id=$2 AND actor_id=$3 LIMIT 1`,
      [environment.mainGuildId, request.params.id, context.userId]
    );
    if (!result.rows[0]) return reply.code(404).send({ success: false, error: "ACTION_NOT_FOUND" });
    return { success: true, data: result.rows[0], timestamp: new Date().toISOString() };
  });
}
