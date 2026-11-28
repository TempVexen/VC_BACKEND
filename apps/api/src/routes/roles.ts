import type { FastifyInstance } from "fastify";

import { environment } from "../config/environment.js";

import { requireAnyControlPermission } from "../services/controlRouteGuard.js";

import {
  getDatabasePool,
  getDatabaseSchema,
  isGuildWhitelisted
} from "@vexmod/database";

type RolesQuery = {
  guildId?: string;
};

type GuildRoleRow = {
  guild_id: string;
  role_id: string;
  name: string;
  color: number;
  position: number;
  managed: boolean;
  mentionable: boolean;
  hoist: boolean;
  updated_at: Date | string;
};

function schemaIdentifier(): string {
  const schema = getDatabaseSchema();

  return `"${schema.replaceAll('"', '""')}"`;
}

function isSnowflake(
  value: string
): boolean {
  return /^\d{16,20}$/.test(value);
}

export async function roleRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get<{
    Querystring: RolesQuery;
  }>(
    "/api/roles",
    async (request, reply) => {
      const controlContext = await requireAnyControlPermission(
        request.headers.authorization,
        ["server.view","members.view","verification.configure","verification.direct_access","tickets.configure","role_panels.view","role_panels.manage","autoroles.view","autoroles.manage","administration.view","settings.access.manage","voice.view","voice.configure"],
        reply
      );
      if (!controlContext) return;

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
            "Debes proporcionar un guildId válido."
        });
      }

      if (guildId !== environment.mainGuildId) {
        return reply.code(403).send({
          success: false,
          error: "GUILD_SCOPE_MISMATCH",
          message: "La sesión de CONTROL no pertenece al servidor solicitado."
        });
      }

      const authorized =
        await isGuildWhitelisted(guildId);

      if (!authorized) {
        return reply.code(403).send({
          success: false,
          error: "GUILD_NOT_AUTHORIZED",
          message:
            "El servidor no está autorizado."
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
              guild_id,
              role_id,
              name,
              color,
              position,
              managed,
              mentionable,
              hoist,
              updated_at
            FROM ${schema}.guild_roles
            WHERE guild_id = $1
            ORDER BY position DESC, name ASC
          `,
          [guildId]
        );

      const rows =
        result.rows as GuildRoleRow[];

      return {
        success: true,

        data: rows.map(
          (row) => ({
            guildId:
              row.guild_id,

            roleId:
              row.role_id,

            name:
              row.name,

            color:
              row.color,

            position:
              row.position,

            managed:
              row.managed,

            mentionable:
              row.mentionable,

            hoist:
              row.hoist,

            updatedAt:
              row.updated_at
          })
        ),

        timestamp:
          new Date().toISOString()
      };
    }
  );
}
