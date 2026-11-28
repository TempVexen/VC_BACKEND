import type { FastifyInstance } from "fastify";

import { authenticateControlSession } from "../services/controlSession.js";
import { hasControlPermission } from "../services/controlPermissions.js";

import {
  getDatabasePool,
  getDatabaseSchema,
  isGuildWhitelisted
} from "@vexmod/database";

type GuildQuery = {
  guildId?: string;
};

type LinkChannelBody = {
  guildId?: string;
  channelType?: string;
  channelId?: string;
};

type DeleteLinkedChannelParams = {
  channelType: string;
};

type DeleteLinkedChannelQuery = {
  guildId?: string;
};

type LinkedChannelRow = {
  guild_id: string;
  channel_type: string;
  channel_id: string;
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

function normalizeChannelType(
  value: string
): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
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
    await isGuildWhitelisted(guildId);

  if (!authorized) {
    reply.code(403).send({
      success: false,
      error: "GUILD_NOT_AUTHORIZED",
      message:
        "El servidor no está autorizado."
    });

    return false;
  }

  return true;
}

async function requireLinkedChannelsPermission(authorization: string | undefined, reply: any): Promise<boolean> {
  const context = await authenticateControlSession(authorization);
  if (!context || !(await hasControlPermission(context, "settings.channels"))) {
    reply.code(403).send({ success: false, error: "CONTROL_PERMISSION_REQUIRED" });
    return false;
  }
  return true;
}

export async function linkedChannelRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get<{
    Querystring: GuildQuery;
  }>(
    "/api/linked-channels",
    async (request, reply) => {
      if (!(await requireLinkedChannelsPermission(request.headers.authorization, reply))) return;
      const guildId =
        request.query.guildId?.trim();

      if (!guildId) {
        return reply.code(400).send({
          success: false,
          error: "GUILD_ID_REQUIRED",
          message:
            "Debes proporcionar guildId."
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
              channel_type,
              channel_id,
              updated_at
            FROM ${schema}.linked_channels
            WHERE guild_id = $1
            ORDER BY channel_type ASC
          `,
          [guildId]
        );

      const rows =
        result.rows as LinkedChannelRow[];

      return {
        success: true,

        data: rows.map(
          (row) => ({
            guildId:
              row.guild_id,

            channelType:
              row.channel_type,

            channelId:
              row.channel_id,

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
    Body: LinkChannelBody;
  }>(
    "/api/linked-channels",
    async (request, reply) => {
      if (!(await requireLinkedChannelsPermission(request.headers.authorization, reply))) return;
      const guildId =
        request.body.guildId?.trim();

      const channelId =
        request.body.channelId?.trim();

      const rawChannelType =
        request.body.channelType?.trim();

      if (
        !guildId ||
        !channelId ||
        !rawChannelType
      ) {
        return reply.code(400).send({
          success: false,
          error: "MISSING_FIELDS",
          message:
            "guildId, channelType y channelId son obligatorios."
        });
      }

      if (!isSnowflake(channelId)) {
        return reply.code(400).send({
          success: false,
          error: "INVALID_CHANNEL_ID",
          message:
            "El channelId no es válido."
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

      const channelType =
        normalizeChannelType(
          rawChannelType
        );

      if (!channelType) {
        return reply.code(400).send({
          success: false,
          error: "INVALID_CHANNEL_TYPE",
          message:
            "El tipo de canal no es válido."
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const channelResult =
        await database.query(
          `
            SELECT channel_id
            FROM ${schema}.guild_channels
            WHERE guild_id = $1
              AND channel_id = $2
            LIMIT 1
          `,
          [
            guildId,
            channelId
          ]
        );

      if (
        channelResult.rowCount === 0
      ) {
        return reply.code(404).send({
          success: false,
          error: "CHANNEL_NOT_FOUND",
          message:
            "Ese canal no pertenece al servidor sincronizado."
        });
      }

      await database.query(
        `
          INSERT INTO ${schema}.linked_channels (
            guild_id,
            channel_type,
            channel_id,
            updated_at
          )
          VALUES (
            $1,
            $2,
            $3,
            NOW()
          )

          ON CONFLICT (
            guild_id,
            channel_type
          )

          DO UPDATE SET
            channel_id =
              EXCLUDED.channel_id,
            updated_at =
              NOW()
        `,
        [
          guildId,
          channelType,
          channelId
        ]
      );

      return {
        success: true,
        message:
          "Canal vinculado correctamente.",
        timestamp:
          new Date().toISOString()
      };
    }
  );

  app.delete<{
    Params: DeleteLinkedChannelParams;
    Querystring: DeleteLinkedChannelQuery;
  }>(
    "/api/linked-channels/:channelType",
    async (request, reply) => {
      if (!(await requireLinkedChannelsPermission(request.headers.authorization, reply))) return;
      const guildId =
        request.query.guildId?.trim();

      if (!guildId) {
        return reply.code(400).send({
          success: false,
          error: "GUILD_ID_REQUIRED",
          message:
            "Debes proporcionar guildId."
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

      const channelType =
        normalizeChannelType(
          request.params.channelType
        );

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            DELETE FROM ${schema}.linked_channels
            WHERE guild_id = $1
              AND channel_type = $2
          `,
          [
            guildId,
            channelType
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
