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

type RoleOptionInput = {
  roleId?: string;
  label?: string;
  emoji?: string | null;
  buttonStyle?: number;
};

type UpdateTemplateBody = {
  channelId?: string;
  title?: string;
  description?: string | null;
  options?: RoleOptionInput[];
};

type PublishTemplateBody = {
  channelId?: string;
};

type PanelRow = {
  id: string;
  guild_id: string;
  channel_id: string;
  message_id: string | null;
  title: string;
  description: string | null;
  enabled: boolean;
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

async function authenticateStaff(
  authorization: string | undefined,
  reply: FastifyReply
): Promise<{ userId: string; guildId: string } | null> {
  const context = await requireControlPermission(authorization, "role_panels.manage", reply);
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
        "La plantilla debe contener al menos un rol."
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
          "Una de las opciones no es válida."
      };
    }

    const roleId =
      item.roleId?.trim();

    const label =
      item.label?.trim();

    if (
      !roleId ||
      !isSnowflake(roleId)
    ) {
      return {
        options: null,
        error:
          "Uno de los roles no es válido."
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
        SELECT
          id,
          guild_id,
          channel_id,
          message_id,
          title,
          description,
          enabled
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

async function hasActionInProgress(
  panelId: string
): Promise<boolean> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const result =
    await database.query(
      `
        SELECT 1
        FROM ${schema}.role_panel_actions
        WHERE panel_id = $1
          AND status IN (
            'pending',
            'processing'
          )
        LIMIT 1
      `,
      [panelId]
    );

  return Boolean(
    result.rows[0]
  );
}

async function queueAction(input: {
  guildId: string;
  actorId: string;
  panelId: string;
  operation:
    | "publish"
    | "sync"
    | "delete";
}): Promise<string> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const result =
    await database.query(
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
        input.guildId,
        input.actorId,
        input.panelId,
        input.operation
      ]
    );

  return String(
    result.rows[0].id
  );
}

export async function rolePanelManagementRoutes(
  app: FastifyInstance
): Promise<void> {

  /*
   * Editar plantilla.
   * Si está publicada, sincroniza el mismo mensaje.
   * Si está desactivada, solo guarda la plantilla.
   */
  app.patch<{
    Params: PanelParams;
    Body: UpdateTemplateBody;
  }>(
    "/api/role-panel-templates/:id",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization,
          reply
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

      if (
        await hasActionInProgress(id)
      ) {
        return reply.code(409).send({
          success: false,
          error:
            "ROLE_PANEL_BUSY",
          message:
            "Este panel todavía está procesando otra acción."
        });
      }

      const channelId =
        request.body
          ?.channelId
          ?.trim() ||
        panel.channel_id;

      if (
        !isSnowflake(channelId) ||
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

      if (
        panel.message_id &&
        channelId !==
          panel.channel_id
      ) {
        return reply.code(409).send({
          success: false,
          error:
            "CHANNEL_CHANGE_REQUIRES_DEACTIVATION",
          message:
            "Desactiva primero el panel para cambiarlo de canal."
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

      let actionId:
        string | null = null;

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

        if (
          panel.enabled &&
          panel.message_id
        ) {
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
                  'sync',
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
        }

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
            "dashboard",
          synchronized:
            Boolean(actionId)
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
   * Desactivar: elimina el mensaje pero conserva
   * la plantilla, opciones y último canal.
   */
  app.post<{
    Params: PanelParams;
  }>(
    "/api/role-panel-templates/:id/deactivate",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization,
          reply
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

      if (
        await hasActionInProgress(id)
      ) {
        return reply.code(409).send({
          success: false,
          error:
            "ROLE_PANEL_BUSY",
          message:
            "Este panel todavía está procesando otra acción."
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      await database.query(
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

      let actionId:
        string | null = null;

      if (panel.message_id) {
        actionId =
          await queueAction({
            guildId:
              staff.guildId,
            actorId:
              staff.userId,
            panelId:
              id,
            operation:
              "delete"
          });
      }

      await addAuditLog({
        guildId:
          staff.guildId,
        actorId:
          staff.userId,
        action:
          "role_panel_deactivated",
        targetType:
          "role_panel",
        targetId:
          id,
        metadata: {
          source:
            "dashboard",
          channelId:
            panel.channel_id,
          messageId:
            panel.message_id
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
   * Volver a publicar eligiendo canal.
   */
  app.post<{
    Params: PanelParams;
    Body: PublishTemplateBody;
  }>(
    "/api/role-panel-templates/:id/publish",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization,
          reply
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

      if (
        await hasActionInProgress(id)
      ) {
        return reply.code(409).send({
          success: false,
          error:
            "ROLE_PANEL_BUSY",
          message:
            "Este panel todavía está procesando otra acción."
        });
      }

      if (panel.message_id) {
        return reply.code(409).send({
          success: false,
          error:
            "ROLE_PANEL_STILL_PUBLISHED",
          message:
            "El panel todavía tiene un mensaje publicado. Desactívalo primero."
        });
      }

      const channelId =
        request.body
          ?.channelId
          ?.trim();

      if (
        !channelId ||
        !isSnowflake(channelId) ||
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
            "Selecciona un canal de texto válido."
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      await database.query(
        `
          UPDATE ${schema}.role_panels
          SET
            channel_id = $3,
            enabled = TRUE,
            updated_at = NOW()
          WHERE id = $1
            AND guild_id = $2
        `,
        [
          id,
          staff.guildId,
          channelId
        ]
      );

      const actionId =
        await queueAction({
          guildId:
            staff.guildId,
          actorId:
            staff.userId,
          panelId:
            id,
          operation:
            "publish"
        });

      await addAuditLog({
        guildId:
          staff.guildId,
        actorId:
          staff.userId,
        action:
          "role_panel_published",
        targetType:
          "role_panel",
        targetId:
          id,
        metadata: {
          source:
            "dashboard",
          channelId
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
   * Eliminar plantilla definitivamente.
   * Solo cuando está desactivada y sin mensaje.
   */
  app.delete<{
    Params: PanelParams;
  }>(
    "/api/role-panel-templates/:id",
    async (request, reply) => {
      const staff =
        await authenticateStaff(
          request.headers.authorization,
          reply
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

      if (
        await hasActionInProgress(id)
      ) {
        return reply.code(409).send({
          success: false,
          error:
            "ROLE_PANEL_BUSY",
          message:
            "Espera a que termine la acción actual antes de eliminar la plantilla."
        });
      }

      if (
        panel.enabled ||
        panel.message_id
      ) {
        return reply.code(409).send({
          success: false,
          error:
            "ROLE_PANEL_MUST_BE_DEACTIVATED",
          message:
            "Desactiva primero el panel y retira su mensaje de Discord."
        });
      }

      const database =
        getDatabasePool();

      const schema =
        schemaIdentifier();

      const result =
        await database.query(
          `
            DELETE FROM ${schema}.role_panels
            WHERE id = $1
              AND guild_id = $2
          `,
          [
            id,
            staff.guildId
          ]
        );

      if (
        (result.rowCount ?? 0) < 1
      ) {
        return reply.code(404).send({
          success: false,
          error:
            "ROLE_PANEL_NOT_FOUND"
        });
      }

      await addAuditLog({
        guildId:
          staff.guildId,
        actorId:
          staff.userId,
        action:
          "role_panel_deleted",
        targetType:
          "role_panel",
        targetId:
          id,
        metadata: {
          source:
            "dashboard",
          title:
            panel.title
        }
      });

      return {
        success: true,
        panelId: id,
        actionId: null,
        timestamp:
          new Date().toISOString()
      };
    }
  );
}
