import type {
  FastifyInstance,
  FastifyReply
} from "fastify";

import {
  getDatabasePool,
  getDatabaseSchema,
  isGuildWhitelisted
} from "@vexmod/database";

import {
  environment
} from "../config/environment.js";

import { requireControlPermission } from "../services/controlRouteGuard.js";

type AuditLogsQuery = {
  search?: string;
  category?: string;
  days?: string;
  page?: string;
  limit?: string;
};

type ActivityRow = {
  id: string;
  source: string;
  guild_id: string;
  actor_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  metadata: Record<string, unknown>;
  status: string;
  error_message: string | null;
  created_at: Date | string;
  category: string;
  actor_username: string | null;
  actor_display_name: string | null;
  actor_avatar_url: string | null;
  target_name: string | null;
  target_avatar_url: string | null;
};

type SummaryRow = {
  total: number | string;
  last_24h: number | string;
  moderation: number | string;
  failed: number | string;
};

const ALLOWED_CATEGORIES =
  new Set([
    "all",
    "moderation",
    "roles",
    "panels",
    "embeds",
    "channels",
    "access",
    "system",
    "other"
  ]);

function schemaIdentifier(): string {
  const schema =
    getDatabaseSchema();

  return `"${schema.replaceAll('"', '""')}"`;
}

function isSnowflake(
  value: string
): boolean {
  return /^\d{16,20}$/.test(value);
}

function positiveInteger(
  value: string | undefined,
  fallback: number,
  max: number
): number {
  const parsed =
    Number.parseInt(
      value ?? "",
      10
    );

  if (
    !Number.isInteger(parsed) ||
    parsed < 1
  ) {
    return fallback;
  }

  return Math.min(
    parsed,
    max
  );
}

async function authenticateStaff(
  authorization: string | undefined,
  reply: FastifyReply
): Promise<{ userId: string; guildId: string } | null> {
  const context = await requireControlPermission(authorization, "logs.view", reply);
  if (!context) return null;
  return { userId: context.userId, guildId: environment.mainGuildId };
}

function buildActivityCte(
  schema: string
): string {
  return `
    WITH raw_activity AS (
      SELECT
        log.id,
        'audit'::TEXT AS source,
        log.guild_id,
        log.actor_id,
        log.action,
        log.target_type,
        log.target_id,
        log.metadata,
        'completed'::TEXT AS status,
        NULL::TEXT AS error_message,
        log.created_at
      FROM ${schema}.audit_logs AS log
      WHERE log.guild_id = $1

      UNION ALL

      SELECT
        action.id,
        'member_action'::TEXT AS source,
        action.guild_id,
        action.actor_id,
        action.action_type AS action,
        'member'::TEXT AS target_type,
        action.target_user_id::TEXT AS target_id,
        jsonb_strip_nulls(
          action.payload ||
          jsonb_build_object(
            'roleId',
            action.role_id::TEXT,
            'roleName',
            role.name
          )
        ) AS metadata,
        action.status,
        action.error_message,
        action.created_at
      FROM ${schema}.member_actions AS action
      LEFT JOIN ${schema}.guild_roles AS role
        ON role.guild_id =
          action.guild_id
        AND role.role_id =
          action.role_id
      WHERE action.guild_id = $1
        AND action.status IN (
          'completed',
          'failed'
        )

      UNION ALL

      SELECT
        action.id,
        'embed_action'::TEXT AS source,
        action.guild_id,
        action.actor_id,
        'embed_publish'::TEXT AS action,
        'channel'::TEXT AS target_type,
        action.channel_id::TEXT AS target_id,
        jsonb_strip_nulls(
          jsonb_build_object(
            'messageId',
            action.message_id::TEXT
          )
        ) AS metadata,
        action.status,
        action.error_message,
        action.created_at
      FROM ${schema}.embed_actions AS action
      WHERE action.guild_id = $1
        AND action.status IN (
          'completed',
          'failed'
        )
    ),

    activity AS (
      SELECT
        raw_activity.*,

        CASE
          WHEN action IN (
            'member_role_add',
            'member_role_remove'
          )
            OR action LIKE 'self_role_%'
            OR action LIKE 'autorole_%'
          THEN 'roles'

          WHEN action LIKE 'role_panel_%'
          THEN 'panels'

          WHEN action LIKE 'embed_%'
          THEN 'embeds'

          WHEN action LIKE 'linked_channel_%'
            OR action LIKE 'channel_%'
          THEN 'channels'

          WHEN action LIKE 'auth_%'
            OR action LIKE 'staff_%'
            OR action LIKE '%login%'
            OR action LIKE '%session%'
          THEN 'access'

          WHEN action LIKE 'member_%'
            OR action LIKE '%ban%'
            OR action LIKE '%kick%'
            OR action LIKE '%timeout%'
            OR action LIKE '%warn%'
          THEN 'moderation'

          WHEN action LIKE 'guild_%'
            OR action LIKE 'bot_%'
            OR action LIKE 'system_%'
          THEN 'system'

          ELSE 'other'
        END AS category

      FROM raw_activity
    ),

    enriched AS (
      SELECT
        activity.*,

        actor.username
          AS actor_username,

        actor.display_name
          AS actor_display_name,

        actor.avatar_url
          AS actor_avatar_url,

        CASE
          WHEN activity.target_type IN (
            'member',
            'user'
          )
          THEN COALESCE(
            target_member.display_name,
            target_ban.display_name,
            target_member.username,
            target_ban.username
          )

          WHEN activity.target_type = 'role'
          THEN target_role.name

          WHEN activity.target_type = 'channel'
          THEN CASE
            WHEN target_channel.name IS NULL
            THEN NULL
            ELSE '#' || target_channel.name
          END

          WHEN activity.target_type = 'role_panel'
          THEN target_panel.title

          ELSE NULL
        END AS target_name,

        CASE
          WHEN activity.target_type IN (
            'member',
            'user'
          )
          THEN COALESCE(
            target_member.avatar_url,
            target_ban.avatar_url
          )

          ELSE NULL
        END AS target_avatar_url

      FROM activity

      LEFT JOIN ${schema}.guild_members
        AS actor
        ON actor.guild_id =
          activity.guild_id
        AND actor.user_id::TEXT =
          activity.actor_id::TEXT

      LEFT JOIN ${schema}.guild_members
        AS target_member
        ON target_member.guild_id =
          activity.guild_id
        AND activity.target_type IN (
          'member',
          'user'
        )
        AND target_member.user_id::TEXT =
          activity.target_id

      LEFT JOIN ${schema}.guild_bans
        AS target_ban
        ON target_ban.guild_id =
          activity.guild_id
        AND activity.target_type IN (
          'member',
          'user'
        )
        AND target_ban.user_id::TEXT =
          activity.target_id

      LEFT JOIN ${schema}.guild_roles
        AS target_role
        ON target_role.guild_id =
          activity.guild_id
        AND activity.target_type =
          'role'
        AND target_role.role_id::TEXT =
          activity.target_id

      LEFT JOIN ${schema}.guild_channels
        AS target_channel
        ON target_channel.guild_id =
          activity.guild_id
        AND activity.target_type =
          'channel'
        AND target_channel.channel_id::TEXT =
          activity.target_id

      LEFT JOIN ${schema}.role_panels
        AS target_panel
        ON activity.target_type =
          'role_panel'
        AND target_panel.id::TEXT =
          activity.target_id
        AND target_panel.guild_id =
          activity.guild_id
    )
  `;
}

export async function auditLogRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get<{
    Querystring: AuditLogsQuery;
  }>(
    "/api/audit-logs",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization,
          reply
        );

      if (!staff) {
        return;
      }

      const category =
        (
          request.query.category ??
          "all"
        )
          .trim()
          .toLowerCase();

      if (
        !ALLOWED_CATEGORIES.has(
          category
        )
      ) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_LOG_CATEGORY",
          message:
            "La categoría de registros no es válida."
        });
      }

      const search =
        request.query.search
          ?.trim()
          .slice(
            0,
            120
          ) ?? "";

      const daysRaw =
        Number.parseInt(
          request.query.days ??
            "0",
          10
        );

      const days =
        [0, 1, 7, 30].includes(
          daysRaw
        )
          ? daysRaw
          : 0;

      const page =
        positiveInteger(
          request.query.page,
          1,
          100_000
        );

      const limit =
        positiveInteger(
          request.query.limit,
          25,
          100
        );

      const offset =
        (page - 1) *
        limit;

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const cte =
        buildActivityCte(
          schema
        );

      const parameters:
        unknown[] = [
          staff.guildId
        ];

      const conditions:
        string[] = [];

      if (
        category !== "all"
      ) {
        parameters.push(
          category
        );

        conditions.push(
          `category = $${parameters.length}`
        );
      }

      if (days > 0) {
        parameters.push(
          days
        );

        conditions.push(
          `created_at >= NOW() - ($${parameters.length}::INTEGER * INTERVAL '1 day')`
        );
      }

      if (search) {
        parameters.push(
          `%${search}%`
        );

        const index =
          parameters.length;

        conditions.push(
          `(
            action ILIKE $${index}
            OR COALESCE(
              actor_display_name,
              ''
            ) ILIKE $${index}
            OR COALESCE(
              actor_username,
              ''
            ) ILIKE $${index}
            OR COALESCE(
              actor_id::TEXT,
              ''
            ) ILIKE $${index}
            OR COALESCE(
              target_name,
              ''
            ) ILIKE $${index}
            OR COALESCE(
              target_id,
              ''
            ) ILIKE $${index}
            OR metadata::TEXT
              ILIKE $${index}
          )`
        );
      }

      const where =
        conditions.length > 0
          ? `WHERE ${conditions.join(
              " AND "
            )}`
          : "";

      const countQuery =
        `
          ${cte}
          SELECT
            COUNT(*)::INTEGER
              AS total
          FROM enriched
          ${where}
        `;

      const dataParameters =
        [...parameters];

      dataParameters.push(
        limit
      );

      const limitIndex =
        dataParameters.length;

      dataParameters.push(
        offset
      );

      const offsetIndex =
        dataParameters.length;

      const dataQuery =
        `
          ${cte}
          SELECT
            *
          FROM enriched
          ${where}
          ORDER BY
            created_at DESC,
            id DESC
          LIMIT $${limitIndex}
          OFFSET $${offsetIndex}
        `;

      const summaryQuery =
        `
          ${cte}
          SELECT
            COUNT(*)::INTEGER
              AS total,

            COUNT(*) FILTER (
              WHERE created_at >=
                NOW() -
                INTERVAL '24 hours'
            )::INTEGER
              AS last_24h,

            COUNT(*) FILTER (
              WHERE category =
                'moderation'
            )::INTEGER
              AS moderation,

            COUNT(*) FILTER (
              WHERE status =
                'failed'
            )::INTEGER
              AS failed

          FROM activity
        `;

      const [
        countResult,
        dataResult,
        summaryResult
      ] =
        await Promise.all([
          database.query(
            countQuery,
            parameters
          ),
          database.query(
            dataQuery,
            dataParameters
          ),
          database.query(
            summaryQuery,
            [staff.guildId]
          )
        ]);

      const total =
        Number(
          countResult.rows[0]
            ?.total ??
            0
        );

      const summary =
        (
          summaryResult.rows[0] ??
          {
            total: 0,
            last_24h: 0,
            moderation: 0,
            failed: 0
          }
        ) as SummaryRow;

      const rows =
        dataResult.rows as
          ActivityRow[];

      return {
        success: true,

        data:
          rows.map(
            (row) => ({
              id:
                String(row.id),
              source:
                row.source,
              guildId:
                String(
                  row.guild_id
                ),
              actorId:
                row.actor_id
                  ? String(
                      row.actor_id
                    )
                  : null,
              actorUsername:
                row.actor_username,
              actorDisplayName:
                row.actor_display_name,
              actorAvatarUrl:
                row.actor_avatar_url,
              action:
                row.action,
              category:
                row.category,
              targetType:
                row.target_type,
              targetId:
                row.target_id,
              targetName:
                row.target_name,
              targetAvatarUrl:
                row.target_avatar_url,
              metadata:
                row.metadata ??
                {},
              status:
                row.status,
              errorMessage:
                row.error_message,
              createdAt:
                row.created_at
            })
          ),

        pagination: {
          page,
          limit,
          total,
          totalPages:
            Math.max(
              1,
              Math.ceil(
                total /
                limit
              )
            ),
          hasMore:
            offset +
              rows.length <
            total
        },

        summary: {
          total:
            Number(
              summary.total ??
                0
            ),
          last24h:
            Number(
              summary.last_24h ??
                0
            ),
          moderation:
            Number(
              summary.moderation ??
                0
            ),
          failed:
            Number(
              summary.failed ??
                0
            )
        },

        timestamp:
          new Date().toISOString()
      };
    }
  );
}
