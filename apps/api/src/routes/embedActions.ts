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

import { requireControlPermission } from "../services/controlRouteGuard.js";

type EmbedActionParams = {
  id: string;
};

type PendingQuery = {
  guildId?: string;
};

type CreateEmbedActionBody = {
  channelId?: string;
  payload?: Record<string, unknown>;
};

type CompleteBody = {
  messageId?: string;
};

type FailedBody = {
  error?: string;
};

type EmbedActionRow = {
  id: string;
  guild_id: string;
  actor_id: string | null;
  channel_id: string;
  payload: Record<string, unknown>;
  status: string;
  message_id: string | null;
  error_message: string | null;
  created_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  updated_at: Date | string;
};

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

function isActionId(
  value: string
): boolean {
  return /^\d+$/.test(value);
}

function authorizeBot(
  authorization: string | undefined
): boolean {
  return (
    authorization ===
    `Bearer ${environment.botHeartbeatSecret}`
  );
}

function serializeAction(
  row: EmbedActionRow
) {
  return {
    id: row.id,
    guildId: row.guild_id,
    actorId: row.actor_id,
    channelId: row.channel_id,
    payload: row.payload,
    status: row.status,
    messageId: row.message_id,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    updatedAt: row.updated_at
  };
}

async function authenticateStaff(
  authorization: string | undefined,
  permission: "embeds.view" | "embeds.publish",
  reply: import("fastify").FastifyReply
) {
  const context = await requireControlPermission(authorization, permission, reply);
  if (!context) return null;
  return {
    user_id: context.userId,
    username: context.username,
    display_name: context.displayName,
    avatar_url: context.avatarUrl
  };
}

export async function embedActionRoutes(
  app: FastifyInstance
): Promise<void> {

  /*
   * VEXEN Control -> API
   * Crear publicación.
   */
  app.post<{
    Body: CreateEmbedActionBody;
  }>(
    "/api/embed-actions",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization,
          "embeds.publish",
          reply
        );

      if (!staff) {
        return reply.code(401).send({
          success: false,
          error: "UNAUTHORIZED",
          message:
            "La sesión no es válida o ya no tiene acceso."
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

      const guildAuthorized =
        await isGuildWhitelisted(
          guildId
        );

      if (!guildAuthorized) {
        return reply.code(403).send({
          success: false,
          error:
            "GUILD_NOT_AUTHORIZED"
        });
      }

      const channelId =
        request.body?.channelId?.trim();

      if (
        !channelId ||
        !isSnowflake(channelId)
      ) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_CHANNEL_ID",
          message:
            "Debes seleccionar un canal válido."
        });
      }

      const payload =
        request.body?.payload;

      if (
        !payload ||
        typeof payload !== "object" ||
        Array.isArray(payload)
      ) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_PAYLOAD",
          message:
            "El contenido del embed no es válido."
        });
      }

      const requestedDeliveryMode =
        payload.deliveryMode ?? "server";

      if (
        requestedDeliveryMode !== "server" &&
        requestedDeliveryMode !== "user"
      ) {
        return reply.code(400).send({
          success: false,
          error: "INVALID_DELIVERY_MODE",
          message: "La identidad de publicación no es válida."
        });
      }

      // La identidad visual nunca se acepta desde el Desktop.
      // Igual que Tickets, la API sella la identidad usando la sesión
      // autenticada y el Bot solo consume esa instantánea confiable.
      const normalizedPayload: Record<string, unknown> = {
        ...payload,
        deliveryMode: requestedDeliveryMode,
        deliveryIdentity:
          requestedDeliveryMode === "user"
            ? {
                userId: staff.user_id,
                username: staff.username,
                displayName: staff.display_name,
                avatarUrl: staff.avatar_url
              }
            : undefined
      };

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      /*
       * No confiamos únicamente en el
       * channelId que envía el Desktop.
       */
      const channelResult =
        await database.query(
          `
            SELECT channel_id
            FROM ${schema}.guild_channels
            WHERE guild_id = $1
              AND channel_id = $2
              AND channel_type IN (0, 5)
            LIMIT 1
          `,
          [
            guildId,
            channelId
          ]
        );

      if (!channelResult.rows[0]) {
        return reply.code(400).send({
          success: false,
          error:
            "CHANNEL_NOT_AVAILABLE",
          message:
            "El canal no pertenece al servidor o no admite mensajes."
        });
      }

      const result =
        await database.query(
          `
            INSERT INTO ${schema}.embed_actions (
              guild_id,
              actor_id,
              channel_id,
              payload,
              status,
              created_at,
              updated_at
            )
            VALUES (
              $1,
              $2,
              $3,
              $4::jsonb,
              'pending',
              NOW(),
              NOW()
            )
            RETURNING *
          `,
          [
            guildId,
            staff.user_id,
            channelId,
            JSON.stringify(normalizedPayload)
          ]
        );

      return reply.code(201).send({
        success: true,
        data: serializeAction(
          result.rows[0] as EmbedActionRow
        ),
        timestamp:
          new Date().toISOString()
      });
    }
  );

  /*
   * VEXEN Control -> API
   * Consultar estado de una publicación.
   */
  app.get<{
    Params: EmbedActionParams;
  }>(
    "/api/embed-actions/:id",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization,
          "embeds.view",
          reply
        );

      if (!staff) {
        return reply.code(401).send({
          success: false,
          error: "UNAUTHORIZED"
        });
      }

      const id =
        request.params.id.trim();

      if (!isActionId(id)) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_ACTION_ID"
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            SELECT *
            FROM ${schema}.embed_actions
            WHERE id = $1
              AND guild_id = $2
            LIMIT 1
          `,
          [
            id,
            environment.mainGuildId
          ]
        );

      if (!result.rows[0]) {
        return reply.code(404).send({
          success: false,
          error:
            "EMBED_ACTION_NOT_FOUND"
        });
      }

      return {
        success: true,
        data: serializeAction(
          result.rows[0] as EmbedActionRow
        ),
        timestamp:
          new Date().toISOString()
      };
    }
  );

  /*
   * VEXEN -> API
   * Obtener publicaciones pendientes.
   */
  app.get<{
    Querystring: PendingQuery;
  }>(
    "/api/bot/embed-actions/pending",
    async (request, reply) => {
      if (
        !authorizeBot(
          request.headers.authorization
        )
      ) {
        return reply.code(401).send({
          success: false,
          error: "UNAUTHORIZED"
        });
      }

      const guildId =
        request.query.guildId?.trim();

      if (
        !guildId ||
        !isSnowflake(guildId)
      ) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_GUILD_ID"
        });
      }

      const guildAuthorized =
        await isGuildWhitelisted(
          guildId
        );

      if (!guildAuthorized) {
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
            SELECT *
            FROM ${schema}.embed_actions
            WHERE guild_id = $1
              AND status = 'pending'
            ORDER BY created_at ASC
            LIMIT 25
          `,
          [guildId]
        );

      return {
        success: true,
        data:
          (
            result.rows as
              EmbedActionRow[]
          ).map(
            serializeAction
          ),
        timestamp:
          new Date().toISOString()
      };
    }
  );

  /*
   * VEXEN reclama la acción.
   */
  app.post<{
    Params: EmbedActionParams;
  }>(
    "/api/bot/embed-actions/:id/processing",
    async (request, reply) => {
      if (
        !authorizeBot(
          request.headers.authorization
        )
      ) {
        return reply.code(401).send({
          success: false,
          error: "UNAUTHORIZED"
        });
      }

      const id =
        request.params.id.trim();

      if (!isActionId(id)) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_ACTION_ID"
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            UPDATE ${schema}.embed_actions
            SET
              status = 'processing',
              started_at =
                COALESCE(
                  started_at,
                  NOW()
                ),
              updated_at = NOW()
            WHERE id = $1
              AND status = 'pending'
            RETURNING *
          `,
          [id]
        );

      if (!result.rows[0]) {
        return reply.code(409).send({
          success: false,
          error:
            "ACTION_NOT_PENDING"
        });
      }

      return {
        success: true,
        data: serializeAction(
          result.rows[0] as EmbedActionRow
        ),
        timestamp:
          new Date().toISOString()
      };
    }
  );

  /*
   * VEXEN confirma publicación.
   */
  app.post<{
    Params: EmbedActionParams;
    Body: CompleteBody;
  }>(
    "/api/bot/embed-actions/:id/completed",
    async (request, reply) => {
      if (
        !authorizeBot(
          request.headers.authorization
        )
      ) {
        return reply.code(401).send({
          success: false,
          error: "UNAUTHORIZED"
        });
      }

      const id =
        request.params.id.trim();

      const messageId =
        request.body?.messageId?.trim();

      if (
        !isActionId(id) ||
        !messageId ||
        !isSnowflake(messageId)
      ) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_COMPLETION_DATA"
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            UPDATE ${schema}.embed_actions
            SET
              status = 'completed',
              message_id = $2,
              error_message = NULL,
              completed_at = NOW(),
              updated_at = NOW()
            WHERE id = $1
              AND status = 'processing'
            RETURNING *
          `,
          [
            id,
            messageId
          ]
        );

      if (!result.rows[0]) {
        return reply.code(409).send({
          success: false,
          error:
            "ACTION_NOT_PROCESSING"
        });
      }

      return {
        success: true,
        data: serializeAction(
          result.rows[0] as EmbedActionRow
        ),
        timestamp:
          new Date().toISOString()
      };
    }
  );

  /*
   * VEXEN reporta error.
   */
  app.post<{
    Params: EmbedActionParams;
    Body: FailedBody;
  }>(
    "/api/bot/embed-actions/:id/failed",
    async (request, reply) => {
      if (
        !authorizeBot(
          request.headers.authorization
        )
      ) {
        return reply.code(401).send({
          success: false,
          error: "UNAUTHORIZED"
        });
      }

      const id =
        request.params.id.trim();

      if (!isActionId(id)) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_ACTION_ID"
        });
      }

      const errorMessage =
        request.body?.error?.trim() ||
        "Error desconocido publicando el embed.";

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            UPDATE ${schema}.embed_actions
            SET
              status = 'failed',
              error_message = $2,
              completed_at = NOW(),
              updated_at = NOW()
            WHERE id = $1
              AND status = 'processing'
            RETURNING *
          `,
          [
            id,
            errorMessage
          ]
        );

      if (!result.rows[0]) {
        return reply.code(409).send({
          success: false,
          error:
            "ACTION_NOT_PROCESSING"
        });
      }

      return {
        success: true,
        data: serializeAction(
          result.rows[0] as EmbedActionRow
        ),
        timestamp:
          new Date().toISOString()
      };
    }
  );
}
