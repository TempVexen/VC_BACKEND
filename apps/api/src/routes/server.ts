import type { FastifyInstance } from "fastify";

import { environment } from "../config/environment.js";

import { requireAnyControlPermission } from "../services/controlRouteGuard.js";

import {
  getDatabasePool,
  getDatabaseSchema,
  isGuildWhitelisted
} from "@vexmod/database";

type ServerQuery = {
  guildId?: string;
};

type GuildProfileRow = {
  guild_id: string;
  name: string;
  icon_url: string | null;
  owner_id: string | null;
  member_count: number;
  human_count: number;
  bot_count: number;
  role_count: number;
  channel_count: number;
  text_channel_count: number;
  voice_channel_count: number;
  category_count: number;
  boost_count: number;
  boost_tier: number;
  discord_created_at: Date | string | null;
  updated_at: Date | string;
};

function schemaIdentifier(): string {
  const schema = getDatabaseSchema();

  return `"${schema.replaceAll('"', '""')}"`;
}

function isSnowflake(value: string): boolean {
  return /^\d{16,20}$/.test(value);
}

export async function serverRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get<{
    Querystring: ServerQuery;
  }>("/api/server", async (request, reply) => {
      const controlContext = await requireAnyControlPermission(
        request.headers.authorization,
        ["server.view"],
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
          "El servidor no está autorizado en VEXEN."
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
            name,
            icon_url,
            owner_id,
            member_count,
            human_count,
            bot_count,
            role_count,
            channel_count,
            text_channel_count,
            voice_channel_count,
            category_count,
            boost_count,
            boost_tier,
            discord_created_at,
            updated_at
          FROM ${schema}.guild_profiles
          WHERE guild_id = $1
          LIMIT 1
        `,
        [guildId]
      );

    const profile =
      result.rows[0] as
        | GuildProfileRow
        | undefined;

    if (!profile) {
      return reply.code(404).send({
        success: false,
        error: "SERVER_PROFILE_NOT_FOUND",
        message:
          "VEXEN todavía no ha sincronizado este servidor."
      });
    }

    return {
      success: true,

      data: {
        id:
          profile.guild_id,

        name:
          profile.name,

        iconUrl:
          profile.icon_url,

        ownerId:
          profile.owner_id,

        authorized: true,

        members: {
          total:
            profile.member_count,

          humans:
            profile.human_count,

          bots:
            profile.bot_count
        },

        roles: {
          total:
            profile.role_count
        },

        channels: {
          total:
            profile.channel_count,

          text:
            profile.text_channel_count,

          voice:
            profile.voice_channel_count,

          categories:
            profile.category_count
        },

        boosts: {
          count:
            profile.boost_count,

          tier:
            profile.boost_tier
        },

        discordCreatedAt:
          profile.discord_created_at,

        synchronizedAt:
          profile.updated_at
      },

      timestamp:
        new Date().toISOString()
    };
  });
}
