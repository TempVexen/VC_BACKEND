import type {
  FastifyInstance,
  FastifyReply
} from "fastify";

import {
  addAuditLog,
  getDatabasePool,
  getDatabaseSchema,
  isGuildWhitelisted
} from "@vexmod/database";

import {
  environment
} from "../config/environment.js";

import { requireControlPermission } from "../services/controlRouteGuard.js";

type PanelParams = {
  id: string;
};

type ActionParams = {
  id: string;
};

type PendingQuery = {
  guildId?: string;
};

type RoleOptionInput = {
  roleId?: string;
  label?: string;
  emoji?: string | null;
  buttonStyle?: number;
};

type CreatePanelBody = {
  channelId?: string;
  title?: string;
  description?: string | null;
  options?: RoleOptionInput[];
};

type UpdatePanelBody = {
  channelId?: string;
  title?: string;
  description?: string | null;
  options?: RoleOptionInput[];
};

type CompleteActionBody = {
  messageId?: string | null;
};

type FailedActionBody = {
  error?: string;
};

type PanelRow = {
  id: string;
  guild_id: string;
  channel_id: string;
  message_id: string | null;
  title: string;
  description: string | null;
  enabled: boolean;
  created_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

type PanelOptionRow = {
  panel_id: string;
  custom_id: string;
  role_id: string;
  label: string;
  emoji: string | null;
  button_style: number;
  position: number;
};

type PanelActionRow = {
  id: string;
  guild_id: string;
  actor_id: string | null;
  panel_id: string;
  operation: string;
  status: string;
  message_id: string | null;
  error_message: string | null;
  created_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  updated_at: Date | string;
};

type NormalizedOption = {
  roleId: string;
  label: string;
  emoji: string | null;
  buttonStyle: number;
  position: number;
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

function isNumericId(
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

async function authenticateStaff(
  authorization: string | undefined,
  reply: FastifyReply,
  permission: "role_panels.view" | "role_panels.manage"
): Promise<{ userId: string; guildId: string } | null> {
  const context = await requireControlPermission(authorization, permission, reply);
  if (!context) return null;
  return { userId: context.userId, guildId: environment.mainGuildId };
}

function normalizeOptions(
  value: RoleOptionInput[] | undefined
): {
  options: NormalizedOption[] | null;
  error: string | null;
} {
  if (
    !Array.isArray(value) ||
    value.length < 1
  ) {
    return {
      options: null,
      error:
        "El panel debe contener al menos un rol."
    };
  }

  if (value.length > 25) {
    return {
      options: null,
      error:
        "Un panel no puede contener más de 25 roles."
    };
  }

  const seen =
    new Set<string>();

  const options:
    NormalizedOption[] = [];

  for (
    let position = 0;
    position < value.length;
    position += 1
  ) {
    const item =
      value[position];

    if (!item) {
      return {
        options: null,
        error:
          "Una de las opciones del panel no es válida."
      };
    }

    const roleId =
      item?.roleId?.trim();

    const label =
      item?.label?.trim();

    if (
      !roleId ||
      !isSnowflake(roleId)
    ) {
      return {
        options: null,
        error:
          "Uno de los roles seleccionados no es válido."
      };
    }

    if (seen.has(roleId)) {
      return {
        options: null,
        error:
          "No puedes añadir el mismo rol dos veces."
      };
    }

    if (
      !label ||
      label.length > 80
    ) {
      return {
        options: null,
        error:
          "Cada botón necesita una etiqueta de máximo 80 caracteres."
      };
    }

    const emoji =
      typeof item.emoji === "string"
        ? item.emoji.trim() || null
        : null;

    if (
      emoji &&
      emoji.length > 100
    ) {
      return {
        options: null,
        error:
          "Uno de los emojis es demasiado largo."
      };
    }

    const style =
      Number.isInteger(
        item.buttonStyle
      )
        ? Number(
            item.buttonStyle
          )
        : 2;

    if (
      ![1, 2, 3, 4].includes(
        style
      )
    ) {
      return {
        options: null,
        error:
          "El estilo de uno de los botones no es válido."
      };
    }

    seen.add(roleId);

    options.push({
      roleId,
      label,
      emoji,
      buttonStyle: style,
      position
    });
  }

  return {
    options,
    error: null
  };
}

async function validateChannel(
  guildId: string,
  channelId: string
): Promise<boolean> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const result =
    await database.query(
      `
        SELECT 1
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

  return Boolean(
    result.rows[0]
  );
}

async function validateRoles(
  guildId: string,
  options: NormalizedOption[]
): Promise<{
  valid: boolean;
  message?: string;
}> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const roleIds =
    options.map(
      (option) =>
        option.roleId
    );

  const result =
    await database.query<{
      role_id: string;
      name: string;
      managed: boolean;
    }>(
      `
        SELECT
          role_id::TEXT AS role_id,
          name,
          managed
        FROM ${schema}.guild_roles
        WHERE guild_id = $1
          AND role_id =
            ANY($2::BIGINT[])
      `,
      [
        guildId,
        roleIds
      ]
    );

  if (
    result.rows.length !==
    roleIds.length
  ) {
    return {
      valid: false,
      message:
        "Uno o más roles ya no existen en el servidor."
    };
  }

  for (
    const role of result.rows
  ) {
    if (
      role.role_id === guildId
    ) {
      return {
        valid: false,
        message:
          "No puedes utilizar @everyone."
      };
    }

    if (role.managed) {
      return {
        valid: false,
        message:
          `El rol ${role.name} está administrado por Discord o una integración.`
      };
    }

    if (
      role.name
        .toUpperCase()
        .startsWith(
          "INT-"
        )
    ) {
      return {
        valid: false,
        message:
          `El rol ${role.name} es interno y no puede utilizarse en un panel público.`
      };
    }
  }

  return {
    valid: true
  };
}

function serializeAction(
  row: PanelActionRow
) {
  return {
    id: row.id,
    guildId: row.guild_id,
    actorId: row.actor_id,
    panelId: row.panel_id,
    operation: row.operation,
    status: row.status,
    messageId: row.message_id,
    errorMessage:
      row.error_message,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt:
      row.completed_at,
    updatedAt: row.updated_at
  };
}

function serializePanel(
  panel: PanelRow,
  options: PanelOptionRow[]
) {
  return {
    id: panel.id,
    guildId: panel.guild_id,
    channelId:
      panel.channel_id,
    messageId:
      panel.message_id,
    title: panel.title,
    description:
      panel.description,
    enabled: panel.enabled,
    createdBy:
      panel.created_by,
    createdAt:
      panel.created_at,
    updatedAt:
      panel.updated_at,

    options:
      options.map(
        (option) => ({
          roleId:
            option.role_id,
          customId:
            option.custom_id,
          label:
            option.label,
          emoji:
            option.emoji,
          buttonStyle:
            Number(
              option.button_style
            ),
          position:
            Number(
              option.position
            )
        })
      )
  };
}

async function getPanel(
  guildId: string,
  panelId: string
): Promise<PanelRow | null> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const result =
    await database.query(
      `
        SELECT *
        FROM ${schema}.role_panels
        WHERE id = $1
          AND guild_id = $2
        LIMIT 1
      `,
      [
        panelId,
        guildId
      ]
    );

  return (
    result.rows[0] as
      PanelRow | undefined
  ) ?? null;
}

async function getOptions(
  panelId: string
): Promise<PanelOptionRow[]> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const result =
    await database.query(
      `
        SELECT
          panel_id,
          custom_id,
          role_id,
          label,
          emoji,
          button_style,
          position
        FROM ${schema}.role_panel_options
        WHERE panel_id = $1
        ORDER BY position ASC
      `,
      [panelId]
    );

  return result.rows as
    PanelOptionRow[];
}

export async function rolePanelRoutes(
  app: FastifyInstance
): Promise<void> {

  /*
   * DASHBOARD
   * Listar paneles.
   */
  app.get(
    "/api/role-panels",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization,
          reply,
          "role_panels.view"
        );

      if (!staff) {
        return;
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            SELECT *
            FROM ${schema}.role_panels
            WHERE guild_id = $1
            ORDER BY created_at DESC
            LIMIT 100
          `,
          [staff.guildId]
        );

      const data = [];

      for (
        const row of
        result.rows as PanelRow[]
      ) {
        data.push(
          serializePanel(
            row,
            await getOptions(
              row.id
            )
          )
        );
      }

      return {
        success: true,
        data,
        timestamp:
          new Date().toISOString()
      };
    }
  );

  /*
   * DASHBOARD
   * Obtener un panel.
   */
  app.get<{
    Params: PanelParams;
  }>(
    "/api/role-panels/:id",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization,
          reply,
          "role_panels.view"
        );

      if (!staff) {
        return;
      }

      const id =
        request.params.id.trim();

      if (!isNumericId(id)) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_PANEL_ID"
        });
      }

      const panel =
        await getPanel(
          staff.guildId,
          id
        );

      if (!panel) {
        return reply.code(404).send({
          success: false,
          error:
            "ROLE_PANEL_NOT_FOUND"
        });
      }

      return {
        success: true,
        data:
          serializePanel(
            panel,
            await getOptions(id)
          ),
        timestamp:
          new Date().toISOString()
      };
    }
  );

  /*
   * DASHBOARD
   * Crear panel.
   */
  app.post<{
    Body: CreatePanelBody;
  }>(
    "/api/role-panels",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization,
          reply,
          "role_panels.manage"
        );

      if (!staff) {
        return;
      }

      const channelId =
        request.body
          ?.channelId
          ?.trim();

      const title =
        request.body
          ?.title
          ?.trim();

      const description =
        typeof request.body
          ?.description ===
          "string"
          ? request.body
              .description
              .trim() || null
          : null;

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

      if (
        !title ||
        title.length > 256
      ) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_TITLE",
          message:
            "El título debe contener entre 1 y 256 caracteres."
        });
      }

      if (
        description &&
        description.length > 4000
      ) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_DESCRIPTION"
        });
      }

      const normalized =
        normalizeOptions(
          request.body?.options
        );

      if (!normalized.options) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_OPTIONS",
          message:
            normalized.error
        });
      }

      if (
        !(await validateChannel(
          staff.guildId,
          channelId
        ))
      ) {
        return reply.code(400).send({
          success: false,
          error:
            "CHANNEL_NOT_AVAILABLE",
          message:
            "El canal seleccionado no está disponible."
        });
      }

      const roleValidation =
        await validateRoles(
          staff.guildId,
          normalized.options
        );

      if (!roleValidation.valid) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_ROLE",
          message:
            roleValidation.message
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const client =
        await database.connect();

      let panelId = "";
      let actionId = "";

      try {
        await client.query(
          "BEGIN"
        );

        const panelResult =
          await client.query(
            `
              INSERT INTO ${schema}.role_panels (
                guild_id,
                channel_id,
                title,
                description,
                enabled,
                created_by,
                created_at,
                updated_at
              )
              VALUES (
                $1,
                $2,
                $3,
                $4,
                TRUE,
                $5,
                NOW(),
                NOW()
              )
              RETURNING id
            `,
            [
              staff.guildId,
              channelId,
              title,
              description,
              staff.userId
            ]
          );

        panelId =
          String(
            panelResult.rows[0].id
          );

        for (
          const option of
          normalized.options
        ) {
          await client.query(
            `
              INSERT INTO ${schema}.role_panel_options (
                panel_id,
                custom_id,
                role_id,
                label,
                emoji,
                button_style,
                position,
                created_at
              )
              VALUES (
                $1,
                $2,
                $3,
                $4,
                $5,
                $6,
                $7,
                NOW()
              )
            `,
            [
              panelId,
              `vexen_role:${panelId}:${option.roleId}`,
              option.roleId,
              option.label,
              option.emoji,
              option.buttonStyle,
              option.position
            ]
          );
        }

        const actionResult =
          await client.query(
            `
              INSERT INTO ${schema}.role_panel_actions (
                guild_id,
                actor_id,
                panel_id,
                operation,
                status,
                created_at,
                updated_at
              )
              VALUES (
                $1,
                $2,
                $3,
                'publish',
                'pending',
                NOW(),
                NOW()
              )
              RETURNING id
            `,
            [
              staff.guildId,
              staff.userId,
              panelId
            ]
          );

        actionId =
          String(
            actionResult.rows[0].id
          );

        await client.query(
          "COMMIT"
        );
      } catch (error) {
        await client.query(
          "ROLLBACK"
        );

        throw error;
      } finally {
        client.release();
      }

      await addAuditLog({
        guildId:
          staff.guildId,
        actorId:
          staff.userId,
        action:
          "role_panel_created",
        targetType:
          "role_panel",
        targetId:
          panelId,
        metadata: {
          source:
            "dashboard",
          channelId,
          title
        }
      });

      return reply.code(201).send({
        success: true,
        panelId,
        actionId,
        timestamp:
          new Date().toISOString()
      });
    }
  );

  /*
   * DASHBOARD
   * Editar panel completo.
   */
  app.patch<{
    Params: PanelParams;
    Body: UpdatePanelBody;
  }>(
    "/api/role-panels/:id",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization,
          reply,
          "role_panels.manage"
        );

      if (!staff) {
        return;
      }

      const id =
        request.params.id.trim();

      if (!isNumericId(id)) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_PANEL_ID"
        });
      }

      const panel =
        await getPanel(
          staff.guildId,
          id
        );

      if (
        !panel ||
        !panel.enabled
      ) {
        return reply.code(404).send({
          success: false,
          error:
            "ROLE_PANEL_NOT_FOUND"
        });
      }

      const channelId =
        request.body
          ?.channelId
          ?.trim() ||
        panel.channel_id;

      if (
        panel.message_id &&
        channelId !==
          panel.channel_id
      ) {
        return reply.code(409).send({
          success: false,
          error:
            "CHANNEL_CHANGE_NOT_SUPPORTED",
          message:
            "Por ahora un panel publicado conserva su canal original."
        });
      }

      const title =
        request.body
          ?.title
          ?.trim() ||
        panel.title;

      const description =
        request.body
          ?.description ===
          undefined
          ? panel.description
          : typeof request.body
              .description ===
              "string"
            ? request.body
                .description
                .trim() || null
            : null;

      if (
        !title ||
        title.length > 256
      ) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_TITLE"
        });
      }

      if (
        description &&
        description.length > 4000
      ) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_DESCRIPTION"
        });
      }

      const currentOptions =
        await getOptions(id);

      const requestedOptions =
        request.body?.options ??
        currentOptions.map(
          (option) => ({
            roleId:
              option.role_id,
            label:
              option.label,
            emoji:
              option.emoji,
            buttonStyle:
              option.button_style
          })
        );

      const normalized =
        normalizeOptions(
          requestedOptions
        );

      if (!normalized.options) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_OPTIONS",
          message:
            normalized.error
        });
      }

      const roleValidation =
        await validateRoles(
          staff.guildId,
          normalized.options
        );

      if (!roleValidation.valid) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_ROLE",
          message:
            roleValidation.message
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const client =
        await database.connect();

      let actionId = "";

      try {
        await client.query(
          "BEGIN"
        );

        await client.query(
          `
            UPDATE ${schema}.role_panels
            SET
              channel_id = $3,
              title = $4,
              description = $5,
              updated_at = NOW()
            WHERE id = $1
              AND guild_id = $2
          `,
          [
            id,
            staff.guildId,
            channelId,
            title,
            description
          ]
        );

        await client.query(
          `
            DELETE FROM ${schema}.role_panel_options
            WHERE panel_id = $1
          `,
          [id]
        );

        for (
          const option of
          normalized.options
        ) {
          await client.query(
            `
              INSERT INTO ${schema}.role_panel_options (
                panel_id,
                custom_id,
                role_id,
                label,
                emoji,
                button_style,
                position,
                created_at
              )
              VALUES (
                $1,
                $2,
                $3,
                $4,
                $5,
                $6,
                $7,
                NOW()
              )
            `,
            [
              id,
              `vexen_role:${id}:${option.roleId}`,
              option.roleId,
              option.label,
              option.emoji,
              option.buttonStyle,
              option.position
            ]
          );
        }

        const operation =
          panel.message_id
            ? "sync"
            : "publish";

        const actionResult =
          await client.query(
            `
              INSERT INTO ${schema}.role_panel_actions (
                guild_id,
                actor_id,
                panel_id,
                operation,
                status,
                created_at,
                updated_at
              )
              VALUES (
                $1,
                $2,
                $3,
                $4,
                'pending',
                NOW(),
                NOW()
              )
              RETURNING id
            `,
            [
              staff.guildId,
              staff.userId,
              id,
              operation
            ]
          );

        actionId =
          String(
            actionResult.rows[0].id
          );

        await client.query(
          "COMMIT"
        );
      } catch (error) {
        await client.query(
          "ROLLBACK"
        );

        throw error;
      } finally {
        client.release();
      }

      await addAuditLog({
        guildId:
          staff.guildId,
        actorId:
          staff.userId,
        action:
          "role_panel_updated",
        targetType:
          "role_panel",
        targetId:
          id,
        metadata: {
          source:
            "dashboard"
        }
      });

      return {
        success: true,
        panelId: id,
        actionId,
        timestamp:
          new Date().toISOString()
      };
    }
  );

  /*
   * DASHBOARD
   * Desactivar y borrar mensaje.
   */
  app.delete<{
    Params: PanelParams;
  }>(
    "/api/role-panels/:id",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization,
          reply,
          "role_panels.manage"
        );

      if (!staff) {
        return;
      }

      const id =
        request.params.id.trim();

      if (!isNumericId(id)) {
        return reply.code(400).send({
          success: false,
          error:
            "INVALID_PANEL_ID"
        });
      }

      const panel =
        await getPanel(
          staff.guildId,
          id
        );

      if (
        !panel ||
        !panel.enabled
      ) {
        return reply.code(404).send({
          success: false,
          error:
            "ROLE_PANEL_NOT_FOUND"
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const client =
        await database.connect();

      let actionId = "";

      try {
        await client.query(
          "BEGIN"
        );

        await client.query(
          `
            UPDATE ${schema}.role_panels
            SET
              enabled = FALSE,
              updated_at = NOW()
            WHERE id = $1
              AND guild_id = $2
          `,
          [
            id,
            staff.guildId
          ]
        );

        const actionResult =
          await client.query(
            `
              INSERT INTO ${schema}.role_panel_actions (
                guild_id,
                actor_id,
                panel_id,
                operation,
                status,
                created_at,
                updated_at
              )
              VALUES (
                $1,
                $2,
                $3,
                'delete',
                'pending',
                NOW(),
                NOW()
              )
              RETURNING id
            `,
            [
              staff.guildId,
              staff.userId,
              id
            ]
          );

        actionId =
          String(
            actionResult.rows[0].id
          );

        await client.query(
          "COMMIT"
        );
      } catch (error) {
        await client.query(
          "ROLLBACK"
        );

        throw error;
      } finally {
        client.release();
      }

      await addAuditLog({
        guildId:
          staff.guildId,
        actorId:
          staff.userId,
        action:
          "role_panel_disabled",
        targetType:
          "role_panel",
        targetId:
          id,
        metadata: {
          source:
            "dashboard"
        }
      });

      return {
        success: true,
        panelId: id,
        actionId,
        timestamp:
          new Date().toISOString()
      };
    }
  );

  /*
   * DASHBOARD
   * Consultar estado de acción.
   */
  app.get<{
    Params: ActionParams;
  }>(
    "/api/role-panel-actions/:id",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization,
          reply,
          "role_panels.manage"
        );

      if (!staff) {
        return;
      }

      const id =
        request.params.id.trim();

      if (!isNumericId(id)) {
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
            FROM ${schema}.role_panel_actions
            WHERE id = $1
              AND guild_id = $2
            LIMIT 1
          `,
          [
            id,
            staff.guildId
          ]
        );

      if (!result.rows[0]) {
        return reply.code(404).send({
          success: false,
          error:
            "ROLE_PANEL_ACTION_NOT_FOUND"
        });
      }

      return {
        success: true,
        data:
          serializeAction(
            result.rows[0] as
              PanelActionRow
          ),
        timestamp:
          new Date().toISOString()
      };
    }
  );

  /*
   * BOT
   * Obtener acciones pendientes.
   */
  app.get<{
    Querystring: PendingQuery;
  }>(
    "/api/bot/role-panel-actions/pending",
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
        request.query
          .guildId
          ?.trim();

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

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            SELECT *
            FROM ${schema}.role_panel_actions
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
              PanelActionRow[]
          ).map(
            serializeAction
          ),
        timestamp:
          new Date().toISOString()
      };
    }
  );

  /*
   * BOT
   * Reclamar acción.
   */
  app.post<{
    Params: ActionParams;
  }>(
    "/api/bot/role-panel-actions/:id/processing",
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

      if (!isNumericId(id)) {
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
            UPDATE ${schema}.role_panel_actions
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
        data:
          serializeAction(
            result.rows[0] as
              PanelActionRow
          )
      };
    }
  );

  /*
   * BOT
   * Completar acción.
   */
  app.post<{
    Params: ActionParams;
    Body: CompleteActionBody;
  }>(
    "/api/bot/role-panel-actions/:id/completed",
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
        request.body
          ?.messageId
          ?.trim() ||
        null;

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            UPDATE ${schema}.role_panel_actions
            SET
              status = 'completed',
              message_id =
                COALESCE(
                  $2,
                  message_id
                ),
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
        data:
          serializeAction(
            result.rows[0] as
              PanelActionRow
          )
      };
    }
  );

  /*
   * BOT
   * Marcar error.
   */
  app.post<{
    Params: ActionParams;
    Body: FailedActionBody;
  }>(
    "/api/bot/role-panel-actions/:id/failed",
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

      const errorMessage =
        request.body
          ?.error
          ?.trim() ||
        "Error desconocido procesando el panel.";

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            UPDATE ${schema}.role_panel_actions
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
        data:
          serializeAction(
            result.rows[0] as
              PanelActionRow
          )
      };
    }
  );
}
