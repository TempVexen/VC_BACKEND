import type { FastifyInstance } from "fastify";

import {
  getDatabasePool,
  getDatabaseSchema,
  isGuildWhitelisted
} from "@vexmod/database";

import { environment } from "../config/environment.js";

import {
  authorizeStaffUser
} from "../services/staffAuthorization.js";

import {
  bearerSessionToken,
  findStaffSession
} from "./auth.js";

type PendingQuery = {
  guildId?: string;
};

type ModerationActionType =
  | "member_timeout"
  | "member_timeout_remove"
  | "member_kick"
  | "member_ban";

type RoleActionType =
  | "member_role_add"
  | "member_role_remove";

type MemberActionType =
  | ModerationActionType
  | RoleActionType;

type CreateMemberActionBody = {
  targetUserId?: string;
  actionType?: MemberActionType;
  roleId?: string;
  payload?: {
    reason?: string;
    durationMs?: number;
    deleteMessageSeconds?: number;
  };
};

type ActionParams = {
  id: string;
};

type CompleteBody = {
  message?: string;
};

type FailedBody = {
  error?: string;
};

type MemberActionRow = {
  id: string;
  guild_id: string;
  actor_id: string | null;
  action_type: string;
  target_user_id: string;
  role_id: string | null;
  payload: Record<string, unknown>;
  status: string;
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

function authorizeBot(
  authorization: string | undefined
): boolean {
  return (
    authorization ===
    `Bearer ${environment.botHeartbeatSecret}`
  );
}

async function authenticateStaff(
  authorization: string | undefined
) {
  const sessionToken =
    bearerSessionToken(
      authorization
    );

  if (!sessionToken) {
    return null;
  }

  const session =
    await findStaffSession(
      sessionToken
    );

  if (!session) {
    return null;
  }

  const authorizationResult =
    await authorizeStaffUser(
      environment.mainGuildId,
      session.user_id
    );

  if (
    !authorizationResult.authorized
  ) {
    return null;
  }

  return session;
}

function serializeAction(
  row: MemberActionRow
) {
  return {
    id: row.id,
    guildId: row.guild_id,
    actorId: row.actor_id,
    actionType: row.action_type,
    targetUserId: row.target_user_id,
    roleId: row.role_id,
    payload: row.payload,
    status: row.status,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    updatedAt: row.updated_at
  };
}

export async function memberActionRoutes(
  app: FastifyInstance
): Promise<void> {

  /*
   * VEXEN Control -> API
   * Crear acción de moderación.
   */
  app.post<{
    Body: CreateMemberActionBody;
  }>(
    "/api/member-actions",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization
        );

      if (!staff) {
        return reply.code(401).send({
          success: false,
          error: "UNAUTHORIZED",
          message:
            "La sesión no es válida o ya no tiene acceso."
        });
      }

      const guildId =
        environment.mainGuildId;

      if (
        !guildId ||
        !isSnowflake(guildId)
      ) {
        return reply.code(500).send({
          success: false,
          error:
            "MAIN_GUILD_NOT_CONFIGURED"
        });
      }

      const guildAuthorized =
        await isGuildWhitelisted(
          guildId
        );

      if (!guildAuthorized) {
        return reply.code(403).send({
          success: false,
          error:
            "GUILD_NOT_AUTHORIZED"
        });
      }

      const targetUserId =
        request.body?.targetUserId?.trim();

      if (
        !targetUserId ||
        !isSnowflake(targetUserId)
      ) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_TARGET_USER_ID",
          message:
            "El miembro seleccionado no es válido."
        });
      }

      const actionType =
        request.body?.actionType;

      const allowedActions:
        MemberActionType[] = [
          "member_role_add",
          "member_role_remove",
          "member_timeout",
          "member_timeout_remove",
          "member_kick",
          "member_ban"
        ];

      if (
        !actionType ||
        !allowedActions.includes(
          actionType
        )
      ) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_ACTION_TYPE",
          message:
            "La acción de moderación no es válida."
        });
      }

      const isRoleAction =
        actionType === "member_role_add" ||
        actionType === "member_role_remove";

      let roleId: string | null = null;

      if (isRoleAction) {
        const requestedRoleId =
          request.body?.roleId?.trim();

        if (
          !requestedRoleId ||
          !isSnowflake(requestedRoleId)
        ) {
          return reply.code(400).send({
            success: false,
            error: "INVALID_ROLE_ID",
            message:
              "Debes seleccionar un rol válido."
          });
        }

        if (requestedRoleId === guildId) {
          return reply.code(400).send({
            success: false,
            error: "EVERYONE_ROLE_PROTECTED",
            message:
              "No se puede modificar el rol @everyone."
          });
        }

        roleId = requestedRoleId;
      }

      const rawPayload =
        request.body?.payload ?? {};

      const reason =
        typeof rawPayload.reason ===
          "string"
          ? rawPayload.reason
              .trim()
              .slice(0, 512)
          : "";

      const payload:
        Record<string, unknown> = {
          reason
        };

      if (
        actionType ===
        "member_timeout"
      ) {
        const durationMs =
          rawPayload.durationMs;

        const maximumTimeout =
          28 * 24 * 60 * 60 * 1000;

        if (
          typeof durationMs !==
            "number" ||
          !Number.isFinite(
            durationMs
          ) ||
          durationMs < 60_000 ||
          durationMs >
            maximumTimeout
        ) {
          return reply.code(400).send({
            success: false,
            error:
              "INVALID_TIMEOUT_DURATION",
            message:
              "La duración del timeout debe estar entre 1 minuto y 28 días."
          });
        }

        payload.durationMs =
          Math.floor(
            durationMs
          );
      }

      if (
        actionType ===
        "member_ban"
      ) {
        const deleteMessageSeconds =
          rawPayload.deleteMessageSeconds ??
          0;

        if (
          typeof deleteMessageSeconds !==
            "number" ||
          !Number.isFinite(
            deleteMessageSeconds
          ) ||
          deleteMessageSeconds < 0 ||
          deleteMessageSeconds >
            604_800
        ) {
          return reply.code(400).send({
            success: false,
            error:
              "INVALID_DELETE_MESSAGE_SECONDS"
          });
        }

        payload.deleteMessageSeconds =
          Math.floor(
            deleteMessageSeconds
          );
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      /*
       * Comprobamos que el usuario
       * pertenece actualmente al servidor.
       */
      const memberResult =
        await database.query(
          `
            SELECT user_id
            FROM ${schema}.guild_members
            WHERE guild_id = $1
              AND user_id = $2
            LIMIT 1
          `,
          [
            guildId,
            targetUserId
          ]
        );

      if (!memberResult.rows[0]) {
        return reply.code(404).send({
          success: false,
          error:
            "MEMBER_NOT_FOUND",
          message:
            "El miembro ya no pertenece al servidor."
        });
      }

      const result =
        await database.query(
          `
            INSERT INTO ${schema}.member_actions (
              guild_id,
              actor_id,
              action_type,
              target_user_id,
              role_id,
              payload,
              status,
              created_at,
              updated_at
            )
            VALUES (
              $1,
              $2,
              $3,
              $4,
              $5,
              $6::jsonb,
              'pending',
              NOW(),
              NOW()
            )
            RETURNING *
          `,
          [
            guildId,
            staff.user_id,
            actionType,
            targetUserId,
            roleId,
            JSON.stringify(
              payload
            )
          ]
        );

      return reply.code(201).send({
        success: true,
        data: serializeAction(
          result.rows[0] as
            MemberActionRow
        ),
        timestamp:
          new Date().toISOString()
      });
    }
  );

  /*
   * VEXEN Control -> API
   * Consultar estado de una acción.
   */
  app.get<{
    Params: ActionParams;
  }>(
    "/api/member-actions/:id",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization
        );

      if (!staff) {
        return reply.code(401).send({
          success: false,
          error: "UNAUTHORIZED"
        });
      }

      const id =
        request.params.id.trim();

      if (!isActionId(id)) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_ACTION_ID"
        });
      }

      const guildId =
        environment.mainGuildId;

      if (
        !guildId ||
        !isSnowflake(guildId)
      ) {
        return reply.code(500).send({
          success: false,
          error:
            "MAIN_GUILD_NOT_CONFIGURED"
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            SELECT
              id,
              guild_id,
              actor_id,
              action_type,
              target_user_id,
              role_id,
              payload,
              status,
              error_message,
              created_at,
              started_at,
              completed_at,
              updated_at
            FROM ${schema}.member_actions
            WHERE id = $1
              AND guild_id = $2
            LIMIT 1
          `,
          [
            id,
            guildId
          ]
        );

      if (!result.rows[0]) {
        return reply.code(404).send({
          success: false,
          error:
            "ACTION_NOT_FOUND",
          message:
            "La acción ya no existe."
        });
      }

      return {
        success: true,
        data: serializeAction(
          result.rows[0] as
            MemberActionRow
        ),
        timestamp:
          new Date().toISOString()
      };
    }
  );
  app.get<{
    Querystring: PendingQuery;
  }>(
    "/api/bot/member-actions/pending",
    async (request, reply) => {
      if (
        !authorizeBot(
          request.headers.authorization
        )
      ) {
        return reply.code(401).send({
          success: false,
          error: "UNAUTHORIZED",
          message:
            "Credenciales del bot invÃ¡lidas."
        });
      }

      const guildId =
        request.query.guildId?.trim();

      if (
        !guildId ||
        !isSnowflake(guildId)
      ) {
        return reply.code(400).send({
          success: false,
          error: "INVALID_GUILD_ID",
          message:
            "Debes proporcionar un guildId vÃ¡lido."
        });
      }

      const authorized =
        await isGuildWhitelisted(guildId);

      if (!authorized) {
        return reply.code(403).send({
          success: false,
          error: "GUILD_NOT_AUTHORIZED",
          message:
            "El servidor no estÃ¡ autorizado."
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            SELECT
              id,
              guild_id,
              actor_id,
              action_type,
              target_user_id,
              role_id,
              payload,
              status,
              error_message,
              created_at,
              started_at,
              completed_at,
              updated_at
            FROM ${schema}.member_actions
            WHERE guild_id = $1
              AND status = 'pending'
            ORDER BY created_at ASC
            LIMIT 25
          `,
          [guildId]
        );

      const rows =
        result.rows as MemberActionRow[];

      return {
        success: true,
        data: rows.map(serializeAction),
        timestamp:
          new Date().toISOString()
      };
    }
  );

  app.post<{
    Params: ActionParams;
  }>(
    "/api/bot/member-actions/:id/processing",
    async (request, reply) => {
      if (
        !authorizeBot(
          request.headers.authorization
        )
      ) {
        return reply.code(401).send({
          success: false,
          error: "UNAUTHORIZED"
        });
      }

      const id =
        request.params.id.trim();

      if (!isActionId(id)) {
        return reply.code(400).send({
          success: false,
          error: "INVALID_ACTION_ID"
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            UPDATE ${schema}.member_actions
            SET
              status = 'processing',
              started_at = COALESCE(
                started_at,
                NOW()
              ),
              updated_at = NOW()
            WHERE id = $1
              AND status = 'pending'
            RETURNING *
          `,
          [id]
        );

      if (!result.rows[0]) {
        return reply.code(409).send({
          success: false,
          error: "ACTION_NOT_PENDING",
          message:
            "La acciÃ³n ya fue tomada o no existe."
        });
      }

      return {
        success: true,
        data: serializeAction(
          result.rows[0] as MemberActionRow
        ),
        timestamp:
          new Date().toISOString()
      };
    }
  );

  app.post<{
    Params: ActionParams;
    Body: CompleteBody;
  }>(
    "/api/bot/member-actions/:id/completed",
    async (request, reply) => {
      if (
        !authorizeBot(
          request.headers.authorization
        )
      ) {
        return reply.code(401).send({
          success: false,
          error: "UNAUTHORIZED"
        });
      }

      const id =
        request.params.id.trim();

      if (!isActionId(id)) {
        return reply.code(400).send({
          success: false,
          error: "INVALID_ACTION_ID"
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            UPDATE ${schema}.member_actions
            SET
              status = 'completed',
              error_message = NULL,
              completed_at = NOW(),
              updated_at = NOW()
            WHERE id = $1
              AND status = 'processing'
            RETURNING *
          `,
          [id]
        );

      if (!result.rows[0]) {
        return reply.code(409).send({
          success: false,
          error: "ACTION_NOT_PROCESSING"
        });
      }

      return {
        success: true,
        data: serializeAction(
          result.rows[0] as MemberActionRow
        ),
        message:
          request.body?.message ?? null,
        timestamp:
          new Date().toISOString()
      };
    }
  );

  app.post<{
    Params: ActionParams;
    Body: FailedBody;
  }>(
    "/api/bot/member-actions/:id/failed",
    async (request, reply) => {
      if (
        !authorizeBot(
          request.headers.authorization
        )
      ) {
        return reply.code(401).send({
          success: false,
          error: "UNAUTHORIZED"
        });
      }

      const id =
        request.params.id.trim();

      if (!isActionId(id)) {
        return reply.code(400).send({
          success: false,
          error: "INVALID_ACTION_ID"
        });
      }

      const errorMessage =
        request.body?.error?.trim() ||
        "Error desconocido ejecutando la acciÃ³n.";

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            UPDATE ${schema}.member_actions
            SET
              status = 'failed',
              error_message = $2,
              completed_at = NOW(),
              updated_at = NOW()
            WHERE id = $1
              AND status = 'processing'
            RETURNING *
          `,
          [
            id,
            errorMessage
          ]
        );

      if (!result.rows[0]) {
        return reply.code(409).send({
          success: false,
          error: "ACTION_NOT_PROCESSING"
        });
      }

      return {
        success: true,
        data: serializeAction(
          result.rows[0] as MemberActionRow
        ),
        timestamp:
          new Date().toISOString()
      };
    }
  );
}








