import type { FastifyInstance } from "fastify";

import { environment } from "../config/environment.js";

import { requireAnyControlPermission } from "../services/controlRouteGuard.js";

import {
  getDatabasePool,
  getDatabaseSchema,
  isGuildWhitelisted
} from "@vexmod/database";

type ChannelsQuery = {
  guildId?: string;
};

type GuildChannelRow = {
  guild_id: string;
  channel_id: string;
  name: string;
  channel_type: number;
  position: number;
  parent_id: string | null;
  nsfw: boolean;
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

export async function channelRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get<{
    Querystring: ChannelsQuery;
  }>(
    "/api/channels",
    async (request, reply) => {
      const controlContext = await requireAnyControlPermission(
        request.headers.authorization,
        ["server.view","verification.configure","verification.panel","tickets.configure","tickets.panel","embeds.view","embeds.publish","role_panels.view","role_panels.manage","cleanup.view","cleanup.configure","administration.view","settings.channels","welcome.view","welcome.configure","voice.view","voice.configure"],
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
              channel_id,
              name,
              channel_type,
              position,
              parent_id,
              nsfw,
              updated_at
            FROM ${schema}.guild_channels
            WHERE guild_id = $1
            ORDER BY
              channel_type ASC,
              position ASC,
              name ASC
          `,
          [guildId]
        );

      const rows =
        result.rows as GuildChannelRow[];

      return {
        success: true,

        data: rows.map(
          (row) => ({
            guildId:
              row.guild_id,

            channelId:
              row.channel_id,

            name:
              row.name,

            type:
              row.channel_type,

            position:
              row.position,

            parentId:
              row.parent_id,

            nsfw:
              row.nsfw,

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
