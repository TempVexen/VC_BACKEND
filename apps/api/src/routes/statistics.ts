import type { FastifyInstance } from "fastify";

import { environment } from "../config/environment.js";

import { requireAnyControlPermission } from "../services/controlRouteGuard.js";

import {
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

type StatisticsQuery = {
  guildId?: string;
  days?: string;
};

type SnapshotRow = {
  member_count: number;
  bot_count: number;
  human_count: number;
  recorded_at: Date | string;
};

type MovementRow = {
  joins: string;
  leaves: string;
};

type DailyRow = {
  day: Date | string;
  members: number;
  humans: number;
  bots: number;
  joins: string;
  leaves: string;
};

function schemaIdentifier(): string {
  const schema = getDatabaseSchema();

  return `"${schema.replaceAll('"', '""')}"`;
}

function parseDays(
  value: string | undefined
): number {
  const parsed = Number.parseInt(
    value ?? "30",
    10
  );

  if (!Number.isInteger(parsed)) {
    return 30;
  }

  return Math.min(
    365,
    Math.max(1, parsed)
  );
}

function isSnowflake(
  value: string
): boolean {
  return /^\d{16,20}$/.test(value);
}

function calculatePercentage(
  current: number,
  previous: number
): number {
  if (previous <= 0) {
    return 0;
  }

  return Number(
    (
      ((current - previous) / previous) *
      100
    ).toFixed(2)
  );
}

async function getSnapshotAtOrBefore(
  guildId: string,
  hoursAgo: number
): Promise<SnapshotRow | null> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();

  const result = await database.query(
    `
      SELECT
        member_count,
        bot_count,
        human_count,
        recorded_at
      FROM ${schema}.guild_statistics
      WHERE guild_id = $1
        AND recorded_at <=
          NOW() - ($2::integer * INTERVAL '1 hour')
      ORDER BY recorded_at DESC
      LIMIT 1
    `,
    [
      guildId,
      hoursAgo
    ]
  );

  return (
    (result.rows[0] as SnapshotRow | undefined) ??
    null
  );
}

export async function statisticsRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get<{
    Querystring: StatisticsQuery;
  }>(
    "/api/statistics/guild",
    async (request, reply) => {
      const controlContext = await requireAnyControlPermission(
        request.headers.authorization,
        ["statistics.view"],
        reply
      );
      if (!controlContext) return;

      const guildId =
        request.query.guildId?.trim();

      const days = parseDays(
        request.query.days
      );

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

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const latestResult =
        await database.query(
          `
            SELECT
              member_count,
              bot_count,
              human_count,
              recorded_at
            FROM ${schema}.guild_statistics
            WHERE guild_id = $1
            ORDER BY recorded_at DESC
            LIMIT 1
          `,
          [guildId]
        );

      const latest =
        latestResult.rows[0] as
          | SnapshotRow
          | undefined;

      const currentMembers =
        latest?.member_count ?? 0;

      const currentHumans =
        latest?.human_count ?? 0;

      const currentBots =
        latest?.bot_count ?? 0;

      const [
        snapshot24h,
        snapshot7d,
        snapshot30d
      ] = await Promise.all([
        getSnapshotAtOrBefore(
          guildId,
          24
        ),

        getSnapshotAtOrBefore(
          guildId,
          24 * 7
        ),

        getSnapshotAtOrBefore(
          guildId,
          24 * 30
        )
      ]);

      const historyResult =
        await database.query(
          `
            SELECT
              member_count,
              bot_count,
              human_count,
              recorded_at
            FROM ${schema}.guild_statistics
            WHERE guild_id = $1
              AND recorded_at >=
                NOW() - (
                  $2::integer *
                  INTERVAL '1 day'
                )
            ORDER BY recorded_at ASC
          `,
          [
            guildId,
            days
          ]
        );

      const movementResult =
        await database.query(
          `
            SELECT
              COUNT(*) FILTER (
                WHERE
                  event_type = 'join'
                  AND is_bot = FALSE
              )::text AS joins,

              COUNT(*) FILTER (
                WHERE
                  event_type = 'leave'
                  AND is_bot = FALSE
              )::text AS leaves

            FROM ${schema}.member_events

            WHERE guild_id = $1
              AND created_at >=
                NOW() - (
                  $2::integer *
                  INTERVAL '1 day'
                )
          `,
          [
            guildId,
            days
          ]
        );

      const peakResult =
        await database.query(
          `
            SELECT
              MAX(member_count)::integer
                AS peak_members
            FROM ${schema}.guild_statistics
            WHERE guild_id = $1
          `,
          [guildId]
        );

      const firstPeriodResult =
        await database.query(
          `
            SELECT
              member_count,
              recorded_at
            FROM ${schema}.guild_statistics
            WHERE guild_id = $1
              AND recorded_at >=
                NOW() - (
                  $2::integer *
                  INTERVAL '1 day'
                )
            ORDER BY recorded_at ASC
            LIMIT 1
          `,
          [
            guildId,
            days
          ]
        );

      const dailyResult =
        await database.query(
          `
            WITH daily_snapshots AS (
              SELECT DISTINCT ON (
                DATE(recorded_at)
              )
                DATE(recorded_at) AS day,
                member_count,
                human_count,
                bot_count
              FROM ${schema}.guild_statistics
              WHERE guild_id = $1
                AND recorded_at >=
                  NOW() - (
                    $2::integer *
                    INTERVAL '1 day'
                  )
              ORDER BY
                DATE(recorded_at),
                recorded_at DESC
            ),

            daily_events AS (
              SELECT
                DATE(created_at) AS day,

                COUNT(*) FILTER (
                  WHERE
                    event_type = 'join'
                    AND is_bot = FALSE
                )::text AS joins,

                COUNT(*) FILTER (
                  WHERE
                    event_type = 'leave'
                    AND is_bot = FALSE
                )::text AS leaves

              FROM ${schema}.member_events

              WHERE guild_id = $1
                AND created_at >=
                  NOW() - (
                    $2::integer *
                    INTERVAL '1 day'
                  )

              GROUP BY DATE(created_at)
            )

            SELECT
              snapshots.day,
              snapshots.member_count AS members,
              snapshots.human_count AS humans,
              snapshots.bot_count AS bots,
              COALESCE(
                events.joins,
                '0'
              ) AS joins,
              COALESCE(
                events.leaves,
                '0'
              ) AS leaves

            FROM daily_snapshots snapshots

            LEFT JOIN daily_events events
              ON events.day =
                snapshots.day

            ORDER BY snapshots.day ASC
          `,
          [
            guildId,
            days
          ]
        );

      const history =
        historyResult.rows as SnapshotRow[];

      const movement =
        movementResult.rows[0] as
          | MovementRow
          | undefined;

      const daily =
        dailyResult.rows as DailyRow[];

      const joins =
        Number(
          movement?.joins ?? 0
        );

      const leaves =
        Number(
          movement?.leaves ?? 0
        );

      const peakMembers =
        Number(
          peakResult.rows[0]
            ?.peak_members ?? 0
        );

      const firstPeriodMembers =
        Number(
          firstPeriodResult.rows[0]
            ?.member_count ??
          currentMembers
        );

      const growth24h =
        snapshot24h
          ? currentMembers -
            snapshot24h.member_count
          : 0;

      const growth7d =
        snapshot7d
          ? currentMembers -
            snapshot7d.member_count
          : 0;

      const growth30d =
        snapshot30d
          ? currentMembers -
            snapshot30d.member_count
          : 0;

      const periodGrowth =
        currentMembers -
        firstPeriodMembers;

      const periodGrowthPercentage =
        calculatePercentage(
          currentMembers,
          firstPeriodMembers
        );

      return {
        success: true,

        data: {
          guildId,
          periodDays: days,

          current: {
            members:
              currentMembers,

            humans:
              currentHumans,

            bots:
              currentBots,

            recordedAt:
              latest?.recorded_at ??
              null
          },

          records: {
            peakMembers
          },

          movement: {
            joins,
            leaves,
            netGrowth:
              joins - leaves
          },

          growth: {
            last24Hours:
              growth24h,

            last7Days:
              growth7d,

            last30Days:
              growth30d,

            selectedPeriod:
              periodGrowth,

            selectedPeriodPercentage:
              periodGrowthPercentage
          },

          comparison: {
            members24HoursAgo:
              snapshot24h
                ?.member_count ??
              null,

            members7DaysAgo:
              snapshot7d
                ?.member_count ??
              null,

            members30DaysAgo:
              snapshot30d
                ?.member_count ??
              null
          },

          history:
            history.map(
              (row) => ({
                members:
                  row.member_count,

                humans:
                  row.human_count,

                bots:
                  row.bot_count,

                recordedAt:
                  row.recorded_at
              })
            ),

          daily:
            daily.map(
              (row) => {
                const dailyJoins =
                  Number(
                    row.joins ?? 0
                  );

                const dailyLeaves =
                  Number(
                    row.leaves ?? 0
                  );

                return {
                  date:
                    row.day,

                  members:
                    row.members,

                  humans:
                    row.humans,

                  bots:
                    row.bots,

                  joins:
                    dailyJoins,

                  leaves:
                    dailyLeaves,

                  netGrowth:
                    dailyJoins -
                    dailyLeaves
                };
              }
            )
        },

        timestamp:
          new Date().toISOString()
      };
    }
  );
}
