import type {
  FastifyInstance
} from "fastify";

import {
  getDatabasePool,
  getDatabaseSchema,
  isGuildWhitelisted
} from "@vexmod/database";

import {
  environment
} from "../config/environment.js";

import { authenticateControlSession } from "../services/controlSession.js";
import { hasControlPermission } from "../services/controlPermissions.js";

type UnbanParams = {
  userId: string;
};

type UnbanBody = {
  reason?: string;
};

function schemaIdentifier(): string {
  const schema =
    getDatabaseSchema();

  return `"${schema.replaceAll('"', '""')}"`;
}

function isSnowflake(
  value: string
): boolean {
  return /^\d{16,20}$/.test(
    value
  );
}

export async function bansRoutes(
  app: FastifyInstance
): Promise<void> {

  app.get(
    "/api/bans",
    async (
      request,
      reply
    ) => {
      const context = await authenticateControlSession(request.headers.authorization);
      if (!context || !(await hasControlPermission(context, "moderation.view"))) {
        return reply.code(403).send({
          success: false,
          error: "CONTROL_PERMISSION_REQUIRED",
          message: "Tu perfil no tiene permiso para consultar moderación."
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

      const authorized =
        await isGuildWhitelisted(
          guildId
        );

      if (!authorized) {
        return reply.code(403).send({
          success: false,
          error:
            "GUILD_NOT_AUTHORIZED"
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
              user_id::TEXT
                AS user_id,

              username,
              display_name,
              avatar_url,
              reason,
              banned_at,
              updated_at

            FROM ${schema}.guild_bans

            WHERE guild_id = $1

            ORDER BY
              banned_at DESC
          `,
          [
            guildId
          ]
        );

      return {
        success: true,

        data:
          result.rows.map(
            (row) => ({
              userId:
                row.user_id,

              username:
                row.username,

              displayName:
                row.display_name,

              avatarUrl:
                row.avatar_url,

              reason:
                row.reason,

              bannedAt:
                row.banned_at,

              updatedAt:
                row.updated_at
            })
          ),

        timestamp:
          new Date().toISOString()
      };
    }
  );

  app.post<{
    Params: UnbanParams;
    Body: UnbanBody;
  }>(
    "/api/bans/:userId/unban",

    async (
      request,
      reply
    ) => {
      const context = await authenticateControlSession(request.headers.authorization);
      if (!context || !(await hasControlPermission(context, "moderation.ban"))) {
        return reply.code(403).send({
          success: false,
          error: "CONTROL_PERMISSION_REQUIRED",
          message: "Tu perfil no tiene permiso para desbanear usuarios."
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

      const targetUserId =
        request.params.userId
          ?.trim();

      if (
        !targetUserId ||
        !isSnowflake(
          targetUserId
        )
      ) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_USER_ID",
          message:
            "El usuario seleccionado no es válido."
        });
      }

      const reason =
        request.body?.reason
          ?.trim()
          .slice(
            0,
            512
          ) ??
        "";

      if (!reason) {
        return reply.code(400).send({
          success: false,
          error:
            "REASON_REQUIRED",
          message:
            "Debes indicar el motivo del desbaneo."
        });
      }

      const authorized =
        await isGuildWhitelisted(
          guildId
        );

      if (!authorized) {
        return reply.code(403).send({
          success: false,
          error:
            "GUILD_NOT_AUTHORIZED"
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const banResult =
        await database.query<{
          username: string;
          display_name: string;
          avatar_url:
            string |
            null;
        }>(
          `
            SELECT
              username,
              display_name,
              avatar_url

            FROM ${schema}.guild_bans

            WHERE guild_id = $1
              AND user_id = $2

            LIMIT 1
          `,
          [
            guildId,
            targetUserId
          ]
        );

      const ban =
        banResult.rows[0];

      if (!ban) {
        return reply.code(404).send({
          success: false,
          error:
            "BAN_NOT_FOUND",
          message:
            "El usuario ya no aparece en la lista de baneados."
        });
      }

      const payload = {
        reason,

        targetSnapshot: {
          username:
            ban.username,

          displayName:
            ban.display_name,

          avatarUrl:
            ban.avatar_url
        }
      };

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
              'member_unban',
              $3,
              NULL,
              $4::jsonb,
              'pending',
              NOW(),
              NOW()
            )

            RETURNING
              id::TEXT AS id,
              guild_id::TEXT
                AS guild_id,
              actor_id::TEXT
                AS actor_id,
              action_type,
              target_user_id::TEXT
                AS target_user_id,
              role_id::TEXT
                AS role_id,
              payload,
              status,
              error_message,
              created_at,
              started_at,
              completed_at,
              updated_at
          `,
          [
            guildId,
            context.userId,
            targetUserId,
            JSON.stringify(
              payload
            )
          ]
        );

      const action =
        result.rows[0];

      return reply
        .code(201)
        .send({
          success: true,

          data: {
            id:
              action.id,

            guildId:
              action.guild_id,

            actorId:
              action.actor_id,

            actionType:
              action.action_type,

            targetUserId:
              action.target_user_id,

            roleId:
              action.role_id,

            payload:
              action.payload,

            status:
              action.status,

            errorMessage:
              action.error_message,

            createdAt:
              action.created_at,

            startedAt:
              action.started_at,

            completedAt:
              action.completed_at,

            updatedAt:
              action.updated_at
          },

          timestamp:
            new Date().toISOString()
        });
    }
  );
}
