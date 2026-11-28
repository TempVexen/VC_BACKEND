import {
  randomBytes,
  scryptSync,
  timingSafeEqual
} from "node:crypto";

import type { FastifyInstance } from "fastify";

import {
  addAuditLog,
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

import { environment } from "../config/environment.js";
import { authenticateControlSession } from "../services/controlSession.js";
import { hasControlPermission, type ControlPermission } from "../services/controlPermissions.js";

type AdminSession = {
  userId: string;
  username: string;
  displayName: string;
  isGuildOwner: boolean;
  hasOwnerRole: boolean;
};

type ActionBody = {
  actionType?: string;
  payload?: Record<string, unknown>;
  password?: string;
};

type PasswordBody = {
  password?: string;
};

type TemplateBody = {
  name?: string;
  description?: string;
};

type RestoreBody = {
  password?: string;
  mode?: "merge" | "exact";
  sections?: {
    guild?: boolean;
    roles?: boolean;
    channels?: boolean;
    permissions?: boolean;
    automod?: boolean;
    expressions?: boolean;
    events?: boolean;
  };
};

const ALLOWED_ACTIONS = new Set([
  "update_guild",
  "create_category",
  "create_channel",
  "create_category_and_channel",
  "create_category_and_move_channels",
  "update_channels",
  "delete_channels",
  "set_channel_overwrites",
  "create_role",
  "update_roles",
  "delete_roles"
]);

const PASSWORD_ACTIONS = new Set([
  "delete_channels",
  "set_channel_overwrites",
  "delete_roles"
]);

const SNAPSHOT_ACTIONS = new Set([
  "delete_channels",
  "set_channel_overwrites",
  "delete_roles"
]);

function schemaIdentifier(): string {
  const schema = getDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

function isStrongEnoughPassword(value: string): boolean {
  return value.length >= 8 && value.length <= 128;
}

function passwordDigest(password: string, salt: string): Buffer {
  return scryptSync(
    `${password}:${environment.sessionSecret}`,
    salt,
    64
  );
}

async function authenticateAdmin(
  authorization: string | undefined,
  permission: ControlPermission = "administration.view"
): Promise<AdminSession | null> {
  const context = await authenticateControlSession(authorization);
  if (!context) return null;
  if (!(await hasControlPermission(context, permission))) return null;

  return {
    userId: context.userId,
    username: context.username,
    displayName: context.displayName,
    isGuildOwner: context.isGuildOwner,
    hasOwnerRole: context.hasOwnerRole
  };
}

async function readPasswordState(): Promise<{
  configured: boolean;
  lockedUntil: Date | null;
  failedAttempts: number;
}> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const result = await database.query<{
    password_hash: string | null;
    locked_until: Date | null;
    failed_attempts: number;
  }>(
    `
      SELECT password_hash, locked_until, failed_attempts
      FROM ${schema}.server_admin_security
      WHERE guild_id = $1
      LIMIT 1
    `,
    [environment.mainGuildId]
  );

  const row = result.rows[0];
  return {
    configured: Boolean(row?.password_hash),
    lockedUntil: row?.locked_until ?? null,
    failedAttempts: row?.failed_attempts ?? 0
  };
}

async function verifyDestructivePassword(password: string): Promise<{
  ok: boolean;
  error?: string;
}> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const result = await database.query<{
    password_hash: string | null;
    password_salt: string | null;
    failed_attempts: number;
    locked_until: Date | null;
  }>(
    `
      SELECT password_hash, password_salt, failed_attempts, locked_until
      FROM ${schema}.server_admin_security
      WHERE guild_id = $1
      LIMIT 1
    `,
    [environment.mainGuildId]
  );

  const row = result.rows[0];
  if (!row?.password_hash || !row.password_salt) {
    return { ok: false, error: "PASSWORD_NOT_CONFIGURED" };
  }

  if (row.locked_until && row.locked_until.getTime() > Date.now()) {
    return { ok: false, error: "PASSWORD_TEMPORARILY_LOCKED" };
  }

  const expected = Buffer.from(row.password_hash, "hex");
  const actual = passwordDigest(password, row.password_salt);
  const matches = expected.length === actual.length && timingSafeEqual(expected, actual);

  if (matches) {
    await database.query(
      `
        UPDATE ${schema}.server_admin_security
        SET failed_attempts = 0,
            locked_until = NULL,
            updated_at = NOW()
        WHERE guild_id = $1
      `,
      [environment.mainGuildId]
    );
    return { ok: true };
  }

  const attempts = (row.failed_attempts ?? 0) + 1;
  const shouldLock = attempts >= 5;

  await database.query(
    `
      UPDATE ${schema}.server_admin_security
      SET failed_attempts = $2,
          locked_until = CASE WHEN $3 THEN NOW() + INTERVAL '5 minutes' ELSE NULL END,
          updated_at = NOW()
      WHERE guild_id = $1
    `,
    [environment.mainGuildId, shouldLock ? 0 : attempts, shouldLock]
  );

  return {
    ok: false,
    error: shouldLock ? "PASSWORD_TEMPORARILY_LOCKED" : "INVALID_PASSWORD"
  };
}

async function createSnapshot(
  name: string,
  actorId: string,
  options?: { automatic?: boolean; reason?: string; description?: string }
): Promise<string> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();

  const stateResult = await database.query<{ state: Record<string, unknown> }>(
    `SELECT state FROM ${schema}.guild_admin_state WHERE guild_id = $1 LIMIT 1`,
    [environment.mainGuildId]
  );

  const state = stateResult.rows[0]?.state;
  if (!state || Object.keys(state).length === 0) {
    throw new Error("SERVER_STATE_NOT_SYNCHRONIZED");
  }

  const result = await database.query<{ id: string }>(
    `
      INSERT INTO ${schema}.server_templates (
        guild_id, name, description, snapshot, created_by, automatic, reason
      ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
      RETURNING id::TEXT AS id
    `,
    [
      environment.mainGuildId,
      name,
      options?.description ?? null,
      JSON.stringify(state),
      actorId,
      options?.automatic ?? false,
      options?.reason ?? null
    ]
  );

  return result.rows[0]!.id;
}

function serializeAction(row: any) {
  return {
    id: String(row.id),
    guildId: String(row.guild_id),
    actorId: String(row.actor_id),
    actionType: row.action_type,
    payload: row.payload ?? {},
    status: row.status,
    result: row.result ?? {},
    errorMessage: row.error_message ?? null,
    snapshotId: row.snapshot_id ? String(row.snapshot_id) : null,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    updatedAt: row.updated_at
  };
}

export async function serverAdministrationRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/admin/access", async (request, reply) => {
    const admin = await authenticateAdmin(request.headers.authorization);
    if (!admin) {
      return reply.code(403).send({ success: false, error: "ADMIN_ACCESS_REQUIRED" });
    }

    const passwordState = await readPasswordState();

    return {
      success: true,
      data: {
        allowed: true,
        isGuildOwner: admin.isGuildOwner,
        hasOwnerRole: admin.hasOwnerRole,
        passwordConfigured: passwordState.configured,
        passwordLockedUntil: passwordState.lockedUntil
      },
      timestamp: new Date().toISOString()
    };
  });

  app.get("/api/admin/state", async (request, reply) => {
    const admin = await authenticateAdmin(request.headers.authorization);
    if (!admin) {
      return reply.code(403).send({ success: false, error: "ADMIN_ACCESS_REQUIRED" });
    }

    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const result = await database.query(
      `SELECT state, updated_at FROM ${schema}.guild_admin_state WHERE guild_id = $1 LIMIT 1`,
      [environment.mainGuildId]
    );

    return {
      success: true,
      data: result.rows[0]
        ? { ...result.rows[0].state, synchronizedAt: result.rows[0].updated_at }
        : null,
      timestamp: new Date().toISOString()
    };
  });

  app.put<{ Body: PasswordBody }>("/api/admin/security/password", async (request, reply) => {
    const admin = await authenticateAdmin(request.headers.authorization);
    if (!admin) {
      return reply.code(403).send({ success: false, error: "ADMIN_ACCESS_REQUIRED" });
    }

    if (!admin.isGuildOwner) {
      return reply.code(403).send({
        success: false,
        error: "GUILD_OWNER_REQUIRED",
        message: "Solo el dueño real del servidor puede crear o cambiar la contraseña destructiva."
      });
    }

    const password = String(request.body?.password ?? "");
    if (!isStrongEnoughPassword(password)) {
      return reply.code(400).send({
        success: false,
        error: "INVALID_PASSWORD",
        message: "La contraseña debe contener entre 8 y 128 caracteres."
      });
    }

    const salt = randomBytes(24).toString("hex");
    const hash = passwordDigest(password, salt).toString("hex");
    const database = getDatabasePool();
    const schema = schemaIdentifier();

    await database.query(
      `
        INSERT INTO ${schema}.server_admin_security (
          guild_id, password_hash, password_salt, failed_attempts, locked_until, updated_by, updated_at
        ) VALUES ($1, $2, $3, 0, NULL, $4, NOW())
        ON CONFLICT (guild_id)
        DO UPDATE SET
          password_hash = EXCLUDED.password_hash,
          password_salt = EXCLUDED.password_salt,
          failed_attempts = 0,
          locked_until = NULL,
          updated_by = EXCLUDED.updated_by,
          updated_at = NOW()
      `,
      [environment.mainGuildId, hash, salt, admin.userId]
    );

    await addAuditLog({
      guildId: environment.mainGuildId,
      actorId: admin.userId,
      action: "admin_destructive_password_changed",
      targetType: "server_admin_security",
      targetId: environment.mainGuildId,
      metadata: { actor: admin.displayName }
    });

    return { success: true, timestamp: new Date().toISOString() };
  });

  app.get("/api/admin/templates", async (request, reply) => {
    const admin = await authenticateAdmin(request.headers.authorization);
    if (!admin) {
      return reply.code(403).send({ success: false, error: "ADMIN_ACCESS_REQUIRED" });
    }

    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const result = await database.query(
      `
        SELECT id::TEXT AS id, name, description, created_by::TEXT AS created_by,
               automatic, reason, created_at,
               jsonb_array_length(COALESCE(snapshot->'channels', '[]'::jsonb)) AS channel_count,
               jsonb_array_length(COALESCE(snapshot->'roles', '[]'::jsonb)) AS role_count
        FROM ${schema}.server_templates
        WHERE guild_id = $1
        ORDER BY created_at DESC
        LIMIT 100
      `,
      [environment.mainGuildId]
    );

    return {
      success: true,
      data: result.rows.map((row: any) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        createdBy: row.created_by,
        automatic: row.automatic,
        reason: row.reason,
        createdAt: row.created_at,
        channelCount: Number(row.channel_count ?? 0),
        roleCount: Number(row.role_count ?? 0)
      })),
      timestamp: new Date().toISOString()
    };
  });

  app.post<{ Body: TemplateBody }>("/api/admin/templates", async (request, reply) => {
    const admin = await authenticateAdmin(request.headers.authorization, "administration.modify");
    if (!admin) {
      return reply.code(403).send({ success: false, error: "ADMIN_ACCESS_REQUIRED" });
    }

    const name = String(request.body?.name ?? "").trim();
    if (!name || name.length > 120) {
      return reply.code(400).send({ success: false, error: "INVALID_TEMPLATE_NAME" });
    }

    try {
      const id = await createSnapshot(name, admin.userId, {
        description: String(request.body?.description ?? "").trim() || undefined
      });

      await addAuditLog({
        guildId: environment.mainGuildId,
        actorId: admin.userId,
        action: "server_template_created",
        targetType: "server_template",
        targetId: id,
        metadata: { name }
      });

      return reply.code(201).send({ success: true, data: { id }, timestamp: new Date().toISOString() });
    } catch (error) {
      if (error instanceof Error && error.message === "SERVER_STATE_NOT_SYNCHRONIZED") {
        return reply.code(409).send({
          success: false,
          error: "SERVER_STATE_NOT_SYNCHRONIZED",
          message: "VEXEN todavía no ha sincronizado el estado administrativo completo del servidor."
        });
      }
      throw error;
    }
  });

  app.delete<{ Params: { id: string }; Body: { password?: string } }>(
    "/api/admin/templates/:id",
    async (request, reply) => {
      const admin = await authenticateAdmin(request.headers.authorization, "administration.destructive");
      if (!admin) {
        return reply.code(403).send({ success: false, error: "ADMIN_ACCESS_REQUIRED" });
      }

      const verified = await verifyDestructivePassword(String(request.body?.password ?? ""));
      if (!verified.ok) {
        return reply.code(403).send({ success: false, error: verified.error });
      }

      const database = getDatabasePool();
      const schema = schemaIdentifier();
      const result = await database.query(
        `DELETE FROM ${schema}.server_templates WHERE guild_id = $1 AND id = $2`,
        [environment.mainGuildId, request.params.id]
      );

      if ((result.rowCount ?? 0) === 0) {
        return reply.code(404).send({ success: false, error: "TEMPLATE_NOT_FOUND" });
      }

      return { success: true, timestamp: new Date().toISOString() };
    }
  );

  app.post<{ Params: { id: string }; Body: RestoreBody }>(
    "/api/admin/templates/:id/restore",
    async (request, reply) => {
      const admin = await authenticateAdmin(request.headers.authorization, "administration.destructive");
      if (!admin) {
        return reply.code(403).send({ success: false, error: "ADMIN_ACCESS_REQUIRED" });
      }

      const verified = await verifyDestructivePassword(String(request.body?.password ?? ""));
      if (!verified.ok) {
        return reply.code(403).send({ success: false, error: verified.error });
      }

      const database = getDatabasePool();
      const schema = schemaIdentifier();
      const template = await database.query(
        `SELECT id FROM ${schema}.server_templates WHERE guild_id = $1 AND id = $2 LIMIT 1`,
        [environment.mainGuildId, request.params.id]
      );

      if ((template.rowCount ?? 0) === 0) {
        return reply.code(404).send({ success: false, error: "TEMPLATE_NOT_FOUND" });
      }

      const backupId = await createSnapshot(
        `Backup automático antes de restaurar #${request.params.id}`,
        admin.userId,
        { automatic: true, reason: "before_template_restore" }
      );

      const result = await database.query<{ id: string }>(
        `
          INSERT INTO ${schema}.server_admin_actions (
            guild_id, actor_id, action_type, payload, snapshot_id
          ) VALUES ($1, $2, 'restore_template', $3::jsonb, $4)
          RETURNING id::TEXT AS id
        `,
        [
          environment.mainGuildId,
          admin.userId,
          JSON.stringify({
            templateId: request.params.id,
            mode: request.body?.mode === "exact" ? "exact" : "merge",
            sections: request.body?.sections ?? {
              guild: true,
              roles: true,
              channels: true,
              permissions: true,
              automod: true,
              expressions: true,
              events: true
            }
          }),
          backupId
        ]
      );

      return reply.code(202).send({
        success: true,
        data: { id: result.rows[0]!.id, snapshotId: backupId },
        timestamp: new Date().toISOString()
      });
    }
  );

  app.post<{ Body: ActionBody }>("/api/admin/actions", async (request, reply) => {
    const admin = await authenticateAdmin(request.headers.authorization, "administration.modify");
    if (!admin) {
      return reply.code(403).send({ success: false, error: "ADMIN_ACCESS_REQUIRED" });
    }

    const actionType = String(request.body?.actionType ?? "");
    if (!ALLOWED_ACTIONS.has(actionType)) {
      return reply.code(400).send({ success: false, error: "INVALID_ACTION_TYPE" });
    }

    if (PASSWORD_ACTIONS.has(actionType)) {
      const destructiveAdmin = await authenticateAdmin(request.headers.authorization, "administration.destructive");
      if (!destructiveAdmin) {
        return reply.code(403).send({ success: false, error: "ADMIN_DESTRUCTIVE_ACCESS_REQUIRED" });
      }
      const verified = await verifyDestructivePassword(String(request.body?.password ?? ""));
      if (!verified.ok) {
        return reply.code(403).send({ success: false, error: verified.error });
      }
    }

    let snapshotId: string | null = null;
    if (SNAPSHOT_ACTIONS.has(actionType)) {
      snapshotId = await createSnapshot(
        `Backup automático antes de ${actionType}`,
        admin.userId,
        { automatic: true, reason: `before_${actionType}` }
      );
    }

    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const result = await database.query<{ id: string }>(
      `
        INSERT INTO ${schema}.server_admin_actions (
          guild_id, actor_id, action_type, payload, snapshot_id
        ) VALUES ($1, $2, $3, $4::jsonb, $5)
        RETURNING id::TEXT AS id
      `,
      [
        environment.mainGuildId,
        admin.userId,
        actionType,
        JSON.stringify(request.body?.payload ?? {}),
        snapshotId
      ]
    );

    await addAuditLog({
      guildId: environment.mainGuildId,
      actorId: admin.userId,
      action: `server_admin_${actionType}_queued`,
      targetType: "server_admin_action",
      targetId: result.rows[0]!.id,
      metadata: { snapshotId }
    });

    return reply.code(202).send({
      success: true,
      data: { id: result.rows[0]!.id, snapshotId },
      timestamp: new Date().toISOString()
    });
  });

  app.get<{ Params: { id: string } }>("/api/admin/actions/:id", async (request, reply) => {
    const admin = await authenticateAdmin(request.headers.authorization);
    if (!admin) {
      return reply.code(403).send({ success: false, error: "ADMIN_ACCESS_REQUIRED" });
    }

    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const result = await database.query(
      `SELECT * FROM ${schema}.server_admin_actions WHERE guild_id = $1 AND id = $2 LIMIT 1`,
      [environment.mainGuildId, request.params.id]
    );

    if ((result.rowCount ?? 0) === 0) {
      return reply.code(404).send({ success: false, error: "ACTION_NOT_FOUND" });
    }

    return {
      success: true,
      data: serializeAction(result.rows[0]),
      timestamp: new Date().toISOString()
    };
  });
}
