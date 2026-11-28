import type {
  FastifyInstance
} from "fastify";

import {
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

import {
  environment
} from "../config/environment.js";

import {
  getBotStatus
} from "../services/botStatus.js";

function schemaIdentifier(): string {
  const schema =
    getDatabaseSchema();

  return `"${schema.replaceAll('"', '""')}"`;
}

async function getConnectedStaffCount(): Promise<number> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const result =
    await database.query<{
      count: string;
    }>(
      `
        SELECT COUNT(
          DISTINCT user_id
        )::TEXT AS count
        FROM ${schema}.staff_sessions
        WHERE guild_id = $1
          AND revoked_at IS NULL
      `,
      [
        environment.mainGuildId
      ]
    );

  return Number(
    result.rows[0]?.count ?? 0
  );
}

export async function statusRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get(
    "/api/status",
    async () => {
      const bot =
        getBotStatus();

      const connectedStaff =
        await getConnectedStaffCount();

      return {
        success: true,
        data: {
          api: "online",
          bot:
            bot.online
              ? "online"
              : "offline",
          connectedStaff
        },
        timestamp:
          new Date().toISOString()
      };
    }
  );
}
