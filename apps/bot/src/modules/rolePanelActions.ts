import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  PermissionFlagsBits,
  type NewsChannel,
  type TextChannel
} from "discord.js";

import {
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

type RolePanelAction = {
  id: string;
  guildId: string;
  actorId: string | null;
  panelId: string;
  operation:
    | "publish"
    | "sync"
    | "delete";
  status: string;
};

type PendingActionsResponse = {
  success: boolean;
  data?: RolePanelAction[];
};

type WorkerOptions = {
  apiBaseUrl: string;
  heartbeatSecret: string;
  mainGuildId: string | null;
  intervalMs?: number;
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

type OptionRow = {
  panel_id: string;
  custom_id: string;
  role_id: string;
  label: string;
  emoji: string | null;
  button_style: number | string;
  position: number | string;
};

function schemaIdentifier(): string {
  const schema =
    getDatabaseSchema();

  return `"${schema.replaceAll('"', '""')}"`;
}

function apiHeaders(
  heartbeatSecret: string
): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Authorization:
      `Bearer ${heartbeatSecret}`
  };
}

function normalizeButtonStyle(
  value: number | string
): ButtonStyle {
  const style =
    Number(value);

  if (style === ButtonStyle.Primary) {
    return ButtonStyle.Primary;
  }

  if (style === ButtonStyle.Success) {
    return ButtonStyle.Success;
  }

  if (style === ButtonStyle.Danger) {
    return ButtonStyle.Danger;
  }

  return ButtonStyle.Secondary;
}

async function markProcessing(
  apiBaseUrl: string,
  heartbeatSecret: string,
  actionId: string
): Promise<boolean> {
  const response =
    await fetch(
      `${apiBaseUrl}/api/bot/role-panel-actions/${actionId}/processing`,
      {
        method: "POST",
        headers:
          apiHeaders(
            heartbeatSecret
          ),
        body: JSON.stringify({})
      }
    );

  return response.ok;
}

async function markCompleted(
  apiBaseUrl: string,
  heartbeatSecret: string,
  actionId: string,
  messageId: string | null
): Promise<void> {
  const response =
    await fetch(
      `${apiBaseUrl}/api/bot/role-panel-actions/${actionId}/completed`,
      {
        method: "POST",
        headers:
          apiHeaders(
            heartbeatSecret
          ),
        body: JSON.stringify({
          messageId
        })
      }
    );

  if (!response.ok) {
    console.error(
      `[VEXEN ROLES] No se pudo completar role_panel_action ${actionId}: ${response.status}`
    );
  }
}

async function markFailed(
  apiBaseUrl: string,
  heartbeatSecret: string,
  actionId: string,
  error: unknown
): Promise<void> {
  const message =
    error instanceof Error
      ? error.message
      : String(error);

  const response =
    await fetch(
      `${apiBaseUrl}/api/bot/role-panel-actions/${actionId}/failed`,
      {
        method: "POST",
        headers:
          apiHeaders(
            heartbeatSecret
          ),
        body: JSON.stringify({
          error: message
        })
      }
    );

  if (!response.ok) {
    console.error(
      `[VEXEN ROLES] No se pudo marcar role_panel_action ${actionId} como fallida: ${response.status}`
    );
  }
}

async function getPanelSnapshot(
  guildId: string,
  panelId: string
): Promise<{
  panel: PanelRow;
  options: OptionRow[];
}> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const panelResult =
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

  const panel =
    panelResult.rows[0] as
      PanelRow | undefined;

  if (!panel) {
    throw new Error(
      "El panel ya no existe."
    );
  }

  const optionResult =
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

  return {
    panel,
    options:
      optionResult.rows as
        OptionRow[]
  };
}

function buildPanelEmbed(
  panel: PanelRow
): EmbedBuilder {
  return new EmbedBuilder()
    .setTitle(
      panel.title.slice(
        0,
        256
      )
    )
    .setDescription(
      panel.description?.trim() ||
      "Pulsa los botones para añadir o quitar tus roles."
    )
    .setColor(0xffffff);
}

function buildPanelComponents(
  options: OptionRow[]
): ActionRowBuilder<ButtonBuilder>[] {
  const rows:
    ActionRowBuilder<ButtonBuilder>[] =
      [];

  const valid =
    options.slice(
      0,
      25
    );

  for (
    let index = 0;
    index < valid.length;
    index += 5
  ) {
    const group =
      valid.slice(
        index,
        index + 5
      );

    const row =
      new ActionRowBuilder<ButtonBuilder>();

    for (
      const option of group
    ) {
      const button =
        new ButtonBuilder()
          .setCustomId(
            option.custom_id
          )
          .setLabel(
            option.label.slice(
              0,
              80
            )
          )
          .setStyle(
            normalizeButtonStyle(
              option.button_style
            )
          );

      if (option.emoji) {
        try {
          button.setEmoji(
            option.emoji
          );
        } catch {
          console.warn(
            `[VEXEN ROLES] Emoji inválido omitido: ${option.emoji}`
          );
        }
      }

      row.addComponents(
        button
      );
    }

    rows.push(row);
  }

  return rows;
}

async function saveMessageId(
  panelId: string,
  messageId: string | null
): Promise<void> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  await database.query(
    `
      UPDATE ${schema}.role_panels
      SET
        message_id = $2,
        updated_at = NOW()
      WHERE id = $1
    `,
    [
      panelId,
      messageId
    ]
  );
}

async function resolveSendChannel(
  client: Client,
  guildId: string,
  channelId: string
): Promise<
  TextChannel |
  NewsChannel |
  null
> {
  const guild =
    client.guilds.cache.get(
      guildId
    ) ??
    await client.guilds.fetch(
      guildId
    );

  const channel =
    guild.channels.cache.get(
      channelId
    ) ??
    await guild.channels
      .fetch(
        channelId
      )
      .catch(() => null);

  if (!channel) {
    return null;
  }

  if (
    channel.type !==
      ChannelType.GuildText &&
    channel.type !==
      ChannelType.GuildAnnouncement
  ) {
    return null;
  }

  return channel as
    TextChannel |
    NewsChannel;
}

async function verifyPublishPermissions(
  channel:
    TextChannel |
    NewsChannel
): Promise<void> {
  const guild =
    channel.guild;

  const botMember =
    guild.members.me ??
    await guild.members.fetchMe();

  const permissions =
    channel.permissionsFor(
      botMember
    );

  if (
    !permissions?.has(
      PermissionFlagsBits.ViewChannel
    ) ||
    !permissions.has(
      PermissionFlagsBits.SendMessages
    )
  ) {
    throw new Error(
      "VEXEN no puede ver o enviar mensajes en el canal del panel."
    );
  }

  if (
    !permissions.has(
      PermissionFlagsBits.EmbedLinks
    )
  ) {
    throw new Error(
      "VEXEN necesita el permiso Insertar enlaces en el canal del panel."
    );
  }
}

async function publishOrSyncPanel(
  client: Client,
  panel: PanelRow,
  options: OptionRow[]
): Promise<string> {
  if (!panel.enabled) {
    throw new Error(
      "El panel está desactivado."
    );
  }

  if (options.length < 1) {
    throw new Error(
      "El panel no contiene ningún rol."
    );
  }

  const channel =
    await resolveSendChannel(
      client,
      panel.guild_id,
      panel.channel_id
    );

  if (!channel) {
    throw new Error(
      "El canal del panel ya no existe o no admite mensajes."
    );
  }

  await verifyPublishPermissions(
    channel
  );

  const payload = {
    embeds: [
      buildPanelEmbed(
        panel
      )
    ],
    components:
      buildPanelComponents(
        options
      )
  };

  if (panel.message_id) {
    const existing =
      await channel.messages
        .fetch(
          panel.message_id
        )
        .catch(
          () => null
        );

    if (existing) {
      await existing.edit(
        payload
      );

      await saveMessageId(
        panel.id,
        existing.id
      );

      console.log(
        `[VEXEN ROLES] Panel ${panel.id} sincronizado (${existing.id}).`
      );

      return existing.id;
    }
  }

  const message =
    await channel.send(
      payload
    );

  await saveMessageId(
    panel.id,
    message.id
  );

  console.log(
    `[VEXEN ROLES] Panel ${panel.id} publicado (${message.id}).`
  );

  return message.id;
}

async function deletePanelMessage(
  client: Client,
  panel: PanelRow
): Promise<null> {
  if (!panel.message_id) {
    await saveMessageId(
      panel.id,
      null
    );

    return null;
  }

  const channel =
    await resolveSendChannel(
      client,
      panel.guild_id,
      panel.channel_id
    );

  if (!channel) {
    await saveMessageId(
      panel.id,
      null
    );

    return null;
  }

  const message =
    await channel.messages
      .fetch(
        panel.message_id
      )
      .catch(
        () => null
      );

  if (message) {
    await message.delete();
  }

  await saveMessageId(
    panel.id,
    null
  );

  console.log(
    `[VEXEN ROLES] Mensaje del panel ${panel.id} eliminado.`
  );

  return null;
}

async function executeRolePanelAction(
  client: Client,
  action: RolePanelAction
): Promise<string | null> {
  const snapshot =
    await getPanelSnapshot(
      action.guildId,
      action.panelId
    );

  if (
    action.operation ===
      "publish" ||
    action.operation ===
      "sync"
  ) {
    return publishOrSyncPanel(
      client,
      snapshot.panel,
      snapshot.options
    );
  }

  if (
    action.operation ===
      "delete"
  ) {
    return deletePanelMessage(
      client,
      snapshot.panel
    );
  }

  throw new Error(
    `Operación de panel no soportada: ${action.operation}`
  );
}

async function processPendingActions(
  client: Client,
  options: WorkerOptions
): Promise<void> {
  if (
    !client.isReady() ||
    !options.mainGuildId
  ) {
    return;
  }

  const url =
    new URL(
      "/api/bot/role-panel-actions/pending",
      options.apiBaseUrl
    );

  url.searchParams.set(
    "guildId",
    options.mainGuildId
  );

  const response =
    await fetch(
      url,
      {
        headers:
          apiHeaders(
            options.heartbeatSecret
          )
      }
    );

  if (!response.ok) {
    throw new Error(
      `La API rechazó la consulta de paneles: ${response.status}`
    );
  }

  const result =
    await response.json() as
      PendingActionsResponse;

  const actions =
    result.data ?? [];

  for (
    const action of actions
  ) {
    const claimed =
      await markProcessing(
        options.apiBaseUrl,
        options.heartbeatSecret,
        action.id
      );

    if (!claimed) {
      continue;
    }

    try {
      const messageId =
        await executeRolePanelAction(
          client,
          action
        );

      await markCompleted(
        options.apiBaseUrl,
        options.heartbeatSecret,
        action.id,
        messageId
      );
    } catch (error) {
      console.error(
        `[VEXEN ROLES] Falló role_panel_action ${action.id}:`,
        error
      );

      await markFailed(
        options.apiBaseUrl,
        options.heartbeatSecret,
        action.id,
        error
      );
    }
  }
}

export function startRolePanelActionWorker(
  client: Client,
  options: WorkerOptions
): () => void {
  const intervalMs =
    options.intervalMs ??
    3_000;

  let running = false;
  let consecutiveFailures = 0;
  let nextAttemptAt = 0;

  const run =
    async (): Promise<void> => {
      if (running || Date.now() < nextAttemptAt) {
        return;
      }

      running = true;

      try {
        await processPendingActions(
          client,
          options
        );
        consecutiveFailures = 0;
        nextAttemptAt = 0;
      } catch (error) {
        consecutiveFailures += 1;
        const retryMs = Math.min(
          30_000,
          intervalMs * 2 ** Math.min(consecutiveFailures, 4)
        );
        nextAttemptAt = Date.now() + retryMs;
        console.warn(
          `[VEXEN ROLES] No se pudieron consultar las acciones pendientes de paneles. Reintento en ${retryMs} ms:`,
          error
        );
      } finally {
        running = false;
      }
    };

  void run();

  const timer =
    setInterval(
      () => {
        void run();
      },
      intervalMs
    );

  return () => {
    clearInterval(
      timer
    );
  };
}