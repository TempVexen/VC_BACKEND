import type { FastifyInstance } from "fastify";

import { authenticateControlSession } from "../services/controlSession.js";
import { hasControlPermission, type ControlPermission } from "../services/controlPermissions.js";

import {
  getDatabasePool,
  getDatabaseSchema,
  isGuildWhitelisted
} from "@vexmod/database";

type GuildQuery = {
  guildId?: string;
};

type CreateAutoroleBody = {
  guildId?: string;
  roleId?: string;
};

type DeleteAutoroleParams = {
  roleId: string;
};

type DeleteAutoroleQuery = {
  guildId?: string;
};

type AutoroleRow = {
  guild_id: string;
  role_id: string;
  created_at: Date | string;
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

async function validateGuild(
  guildId: string,
  reply: any
): Promise<boolean> {
  if (!isSnowflake(guildId)) {
    reply.code(400).send({
      success: false,
      error: "INVALID_GUILD_ID",
      message:
        "El guildId no es válido."
    });

    return false;
  }

  const authorized =
    await isGuildWhitelisted(
      guildId
    );

  if (!authorized) {
    reply.code(403).send({
      success: false,
      error:
        "GUILD_NOT_AUTHORIZED",
      message:
        "El servidor no está autorizado."
    });

    return false;
  }

  return true;
}

async function requireAutorolePermission(authorization: string | undefined, permission: ControlPermission, reply: any) {
  const context = await authenticateControlSession(authorization);
  if (!context || !(await hasControlPermission(context, permission))) {
    reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED" });
    return false;
  }
  return true;
}

export async function autoroleRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get<{
    Querystring: GuildQuery;
  }>(
    "/api/autoroles",
    async (request, reply) => {
      if (!(await requireAutorolePermission(request.headers.authorization, "autoroles.view", reply))) return;
      const guildId =
        request.query.guildId?.trim();

      if (!guildId) {
        return reply.code(400).send({
          success: false,
          error:
            "GUILD_ID_REQUIRED",
          message:
            "Debes indicar guildId."
        });
      }

      if (
        !(await validateGuild(
          guildId,
          reply
        ))
      ) {
        return;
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
              created_at
            FROM ${schema}.autoroles
            WHERE guild_id = $1
            ORDER BY created_at ASC
          `,
          [guildId]
        );

      const rows =
        result.rows as AutoroleRow[];

      return {
        success: true,

        data: rows.map(
          (row) => ({
            guildId:
              row.guild_id,
            roleId:
              row.role_id,
            createdAt:
              row.created_at
          })
        ),

        timestamp:
          new Date().toISOString()
      };
    }
  );

  app.post<{
    Body: CreateAutoroleBody;
  }>(
    "/api/autoroles",
    async (request, reply) => {
      if (!(await requireAutorolePermission(request.headers.authorization, "autoroles.manage", reply))) return;
      const guildId =
        request.body.guildId?.trim();

      const roleId =
        request.body.roleId?.trim();

      if (!guildId || !roleId) {
        return reply.code(400).send({
          success: false,
          error:
            "MISSING_FIELDS",
          message:
            "guildId y roleId son obligatorios."
        });
      }

      if (!isSnowflake(roleId)) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_ROLE_ID",
          message:
            "El roleId no es válido."
        });
      }

      if (
        !(await validateGuild(
          guildId,
          reply
        ))
      ) {
        return;
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      await database.query(
        `
          INSERT INTO ${schema}.autoroles (
            guild_id,
            role_id
          )
          VALUES ($1, $2)
          ON CONFLICT DO NOTHING
        `,
        [
          guildId,
          roleId
        ]
      );

      return {
        success: true,
        message:
          "Autorol guardado correctamente.",
        timestamp:
          new Date().toISOString()
      };
    }
  );

  app.delete<{
    Params: DeleteAutoroleParams;
    Querystring: DeleteAutoroleQuery;
  }>(
    "/api/autoroles/:roleId",
    async (request, reply) => {
      if (!(await requireAutorolePermission(request.headers.authorization, "autoroles.manage", reply))) return;
      const guildId =
        request.query.guildId?.trim();

      const roleId =
        request.params.roleId.trim();

      if (!guildId) {
        return reply.code(400).send({
          success: false,
          error:
            "GUILD_ID_REQUIRED",
          message:
            "Debes indicar guildId."
        });
      }

      if (
        !isSnowflake(roleId)
      ) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_ROLE_ID",
          message:
            "El roleId no es válido."
        });
      }

      if (
        !(await validateGuild(
          guildId,
          reply
        ))
      ) {
        return;
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            DELETE FROM ${schema}.autoroles
            WHERE guild_id = $1
              AND role_id = $2
          `,
          [
            guildId,
            roleId
          ]
        );

      return {
        success: true,
        deleted:
          (result.rowCount ?? 0) > 0,
        timestamp:
          new Date().toISOString()
      };
    }
  );
}
