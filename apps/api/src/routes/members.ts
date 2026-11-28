import type { FastifyInstance } from "fastify";

import { environment } from "../config/environment.js";

import { requireAnyControlPermission } from "../services/controlRouteGuard.js";

import {
  getDatabasePool,
  getDatabaseSchema,
  isGuildWhitelisted
} from "@vexmod/database";

type MembersQuery = {
  guildId?: string;
  type?: string;
  search?: string;
};

type GuildMemberRow = {
  guild_id: string;
  user_id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  bot: boolean;
  joined_at: Date | string | null;
  discord_created_at: Date | string;
  role_ids: string[];
  role_names: string[];
  updated_at: Date | string;
};

type MemberSummaryRow = {
  total: number;
  humans: number;
  bots: number;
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

export async function memberRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get<{
    Querystring: MembersQuery;
  }>(
    "/api/members",
    async (request, reply) => {
      const controlContext = await requireAnyControlPermission(
        request.headers.authorization,
        ["members.view","moderation.view","verification.direct_access","tickets.view","tickets.configure","settings.access.manage","inbox.view","inbox.send","voice.view","voice.manage","welcome.test"],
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

      const type =
        request.query.type?.trim().toLowerCase() ||
        "all";

      if (
        type !== "all" &&
        type !== "humans" &&
        type !== "bots"
      ) {
        return reply.code(400).send({
          success: false,
          error: "INVALID_MEMBER_TYPE",
          message:
            "type debe ser all, humans o bots."
        });
      }

      const search =
        request.query.search?.trim() || "";

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const parameters: unknown[] = [
        guildId
      ];

      const conditions: string[] = [
        "guild_id = $1"
      ];

      if (type === "humans") {
        conditions.push(
          "bot = FALSE"
        );
      }

      if (type === "bots") {
        conditions.push(
          "bot = TRUE"
        );
      }

      if (search) {
        parameters.push(
          `%${search}%`
        );

        const searchIndex =
          parameters.length;

        conditions.push(
          `(
            username ILIKE $${searchIndex}
            OR display_name ILIKE $${searchIndex}
            OR user_id::TEXT ILIKE $${searchIndex}
          )`
        );
      }

      const result =
        await database.query(
          `
            SELECT
              guild_id,
              user_id,
              username,
              display_name,
              avatar_url,
              bot,
              joined_at,
              discord_created_at,
              role_ids,
              ARRAY(
                SELECT r.name
                FROM ${schema}.guild_roles r
                WHERE r.guild_id = guild_members.guild_id
                  AND r.role_id = ANY(guild_members.role_ids)
                ORDER BY r.position DESC, r.name ASC
              ) AS role_names,
              updated_at
            FROM ${schema}.guild_members
            WHERE ${conditions.join(" AND ")}
            ORDER BY
              bot ASC,
              joined_at DESC NULLS LAST,
              display_name ASC
          `,
          parameters
        );

      const summaryResult =
        await database.query(
          `
            SELECT
              COUNT(*)::INTEGER AS total,
              COUNT(*) FILTER (
                WHERE bot = FALSE
              )::INTEGER AS humans,
              COUNT(*) FILTER (
                WHERE bot = TRUE
              )::INTEGER AS bots
            FROM ${schema}.guild_members
            WHERE guild_id = $1
          `,
          [guildId]
        );

      const rows =
        result.rows as GuildMemberRow[];

      const summary =
        summaryResult.rows[0] as
          MemberSummaryRow | undefined;

      return {
        success: true,

        summary: {
          total:
            summary?.total ?? 0,

          humans:
            summary?.humans ?? 0,

          bots:
            summary?.bots ?? 0
        },

        data: rows.map(
          (row) => ({
            guildId:
              row.guild_id,

            userId:
              row.user_id,

            username:
              row.username,

            displayName:
              row.display_name,

            avatarUrl:
              row.avatar_url,

            bot:
              row.bot,

            joinedAt:
              row.joined_at,

            discordCreatedAt:
              row.discord_created_at,

            roleIds:
              row.role_ids,

            roleNames:
              row.role_names ?? [],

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