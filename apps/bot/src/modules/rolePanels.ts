import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  Events,
  PermissionFlagsBits,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
  type Role,
  type TextBasedChannel
} from "discord.js";

import {
  addAuditLog,
  getDatabasePool,
  getDatabaseSchema,
  isGuildWhitelisted
} from "@vexmod/database";

type RolePanelModuleOptions = {
  mainGuildId: string | null;
};

type RolePanelRecord = {
  id: string;
  guild_id: string;
  channel_id: string;
  message_id: string | null;
  title: string;
  description: string | null;
  enabled: boolean;
};

type RolePanelOptionRecord = {
  panel_id: string;
  custom_id: string;
  role_id: string;
  label: string;
  emoji: string | null;
  button_style: number;
  position: number;
};

function schemaIdentifier(): string {
  const schema = getDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

function normalizeButtonStyle(value: number): ButtonStyle {
  if (value === ButtonStyle.Primary) {
    return ButtonStyle.Primary;
  }

  if (value === ButtonStyle.Success) {
    return ButtonStyle.Success;
  }

  if (value === ButtonStyle.Danger) {
    return ButtonStyle.Danger;
  }

  return ButtonStyle.Secondary;
}

const ROLE_PANEL_CUSTOM_ID_PREFIX = "vexen_role";
const LEGACY_ROLE_PANEL_CUSTOM_ID_PREFIX = "vexmod_role";

function createCustomId(panelId: string, roleId: string): string {
  return `${ROLE_PANEL_CUSTOM_ID_PREFIX}:${panelId}:${roleId}`;
}

function parseCustomId(
  customId: string
): {
  panelId: string;
  roleId: string;
} | null {
  const match =
    /^(?:vexen_role|vexmod_role):(\d+):(\d+)$/.exec(customId);

  if (!match?.[1] || !match[2]) {
    return null;
  }

  return {
    panelId: match[1],
    roleId: match[2]
  };
}

function isRolePanelCustomId(customId: string): boolean {
  return (
    customId.startsWith(`${ROLE_PANEL_CUSTOM_ID_PREFIX}:`) ||
    customId.startsWith(`${LEGACY_ROLE_PANEL_CUSTOM_ID_PREFIX}:`)
  );
}

async function respond(
  interaction:
    | ChatInputCommandInteraction
    | ButtonInteraction,
  content: string
): Promise<void> {
  if (interaction.replied || interaction.deferred) {
    await interaction.followUp({
      content,
      ephemeral: true
    });

    return;
  }

  await interaction.reply({
    content,
    ephemeral: true
  });
}

async function requireAuthorizedGuild(
  interaction: ChatInputCommandInteraction
): Promise<boolean> {
  if (!interaction.guildId || !interaction.guild) {
    await respond(
      interaction,
      "❌ Este comando solo funciona dentro de un servidor."
    );

    return false;
  }

  const authorized = await isGuildWhitelisted(
    interaction.guildId
  );

  if (!authorized) {
    await respond(
      interaction,
      "❌ Este servidor no está autorizado para utilizar VEXEN."
    );

    return false;
  }

  return true;
}

function canManageRole(
  guild: Guild,
  role: Role
): {
  allowed: boolean;
  reason?: string;
} {
  if (role.id === guild.id) {
    return {
      allowed: false,
      reason: "No puedes utilizar el rol @everyone."
    };
  }

  if (role.managed) {
    return {
      allowed: false,
      reason:
        "Ese rol pertenece a una integración o a otro bot."
    };
  }

  const botMember = guild.members.me;

  if (!botMember) {
    return {
      allowed: false,
      reason:
        "No se pudo comprobar la jerarquía de VEXEN."
    };
  }

  if (
    botMember.roles.highest.comparePositionTo(role) <= 0
  ) {
    return {
      allowed: false,
      reason:
        "El rol de VEXEN debe estar por encima del rol seleccionado."
    };
  }

  return {
    allowed: true
  };
}

async function resolveSelectedRole(
  interaction: ChatInputCommandInteraction
): Promise<Role | null> {
  if (!interaction.guild) {
    return null;
  }

  const selected = interaction.options.getRole(
    "rol",
    true
  );

  return (
    interaction.guild.roles.cache.get(selected.id) ??
    await interaction.guild.roles
      .fetch(selected.id)
      .catch(() => null)
  );
}

async function createPanelRecord(input: {
  guildId: string;
  channelId: string;
  title: string;
  description: string | null;
  createdBy: string;
}): Promise<string> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();

  const result = await database.query(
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
      VALUES ($1, $2, $3, $4, TRUE, $5, NOW(), NOW())
      RETURNING id
    `,
    [
      input.guildId,
      input.channelId,
      input.title,
      input.description,
      input.createdBy
    ]
  );

  const row = result.rows[0] as
    | {
        id: string;
      }
    | undefined;

  if (!row?.id) {
    throw new Error(
      "PostgreSQL no devolvió el ID del panel."
    );
  }

  return String(row.id);
}

async function savePanelMessageId(
  panelId: string,
  messageId: string
): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();

  await database.query(
    `
      UPDATE ${schema}.role_panels
      SET message_id = $2,
          updated_at = NOW()
      WHERE id = $1
    `,
    [panelId, messageId]
  );
}

async function addPanelOption(input: {
  panelId: string;
  roleId: string;
  label: string;
  emoji: string | null;
}): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();

  const positionResult = await database.query(
    `
      SELECT COALESCE(MAX(position), -1) + 1 AS next_position
      FROM ${schema}.role_panel_options
      WHERE panel_id = $1
    `,
    [input.panelId]
  );

  const row = positionResult.rows[0] as
    | {
        next_position: number | string;
      }
    | undefined;

  const position = Number(row?.next_position ?? 0);

  if (position >= 25) {
    throw new Error(
      "Un panel no puede contener más de 25 roles."
    );
  }

  await database.query(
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
      VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
      ON CONFLICT (panel_id, role_id)
      DO UPDATE SET
        label = EXCLUDED.label,
        emoji = EXCLUDED.emoji,
        position = EXCLUDED.position
    `,
    [
      input.panelId,
      createCustomId(input.panelId, input.roleId),
      input.roleId,
      input.label,
      input.emoji,
      ButtonStyle.Secondary,
      position
    ]
  );
}

async function getPanel(
  panelId: string,
  guildId?: string
): Promise<RolePanelRecord | null> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();

  const parameters: string[] = [panelId];

  let guildCondition = "";

  if (guildId) {
    parameters.push(guildId);
    guildCondition = "AND guild_id = $2";
  }

  const result = await database.query(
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
        ${guildCondition}
      LIMIT 1
    `,
    parameters
  );

  return (
    result.rows[0] as RolePanelRecord | undefined
  ) ?? null;
}

async function getPanelOptions(
  panelId: string
): Promise<RolePanelOptionRecord[]> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();

  const result = await database.query(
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

  return result.rows as RolePanelOptionRecord[];
}

async function listPanels(
  guildId: string
): Promise<RolePanelRecord[]> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();

  const result = await database.query(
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
      WHERE guild_id = $1
        AND enabled = TRUE
      ORDER BY created_at DESC
      LIMIT 25
    `,
    [guildId]
  );

  return result.rows as RolePanelRecord[];
}

async function disablePanel(
  panelId: string,
  guildId: string
): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();

  await database.query(
    `
      UPDATE ${schema}.role_panels
      SET enabled = FALSE,
          updated_at = NOW()
      WHERE id = $1
        AND guild_id = $2
    `,
    [panelId, guildId]
  );
}

function buildPanelComponents(
  options: RolePanelOptionRecord[]
): ActionRowBuilder<ButtonBuilder>[] {
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];

  for (let index = 0; index < options.length; index += 5) {
    const group = options.slice(index, index + 5);

    const row = new ActionRowBuilder<ButtonBuilder>();

    for (const option of group) {
      const button = new ButtonBuilder()
        .setCustomId(option.custom_id)
        .setLabel(option.label.slice(0, 80))
        .setStyle(
          normalizeButtonStyle(option.button_style)
        );

      if (option.emoji) {
        try {
          button.setEmoji(option.emoji);
        } catch {
          console.warn(
            `[VEXEN ROLES] Emoji inválido omitido: ${option.emoji}`
          );
        }
      }

      row.addComponents(button);
    }

    rows.push(row);
  }

  return rows;
}

function buildPanelEmbed(
  panel: RolePanelRecord
): EmbedBuilder {
  return new EmbedBuilder()
    .setTitle(panel.title)
    .setDescription(
      panel.description?.trim() ||
      "Pulsa los botones para añadir o quitar tus roles."
    )
    .setColor(0xffffff);
}

async function resolveTextChannel(
  interaction: ChatInputCommandInteraction
): Promise<TextBasedChannel | null> {
  if (!interaction.guild || !interaction.channelId) {
    return null;
  }

  const channel =
    interaction.guild.channels.cache.get(
      interaction.channelId
    ) ??
    await interaction.guild.channels
      .fetch(interaction.channelId)
      .catch(() => null);

  if (!channel?.isTextBased()) {
    return null;
  }

  return channel;
}

async function refreshPanelMessage(
  client: Client,
  panelId: string
): Promise<void> {
  const panel = await getPanel(panelId);

  if (
    !panel ||
    !panel.enabled ||
    !panel.message_id
  ) {
    return;
  }

  const guild =
    client.guilds.cache.get(panel.guild_id) ??
    await client.guilds
      .fetch(panel.guild_id)
      .catch(() => null);

  if (!guild) {
    return;
  }

  const channel =
    guild.channels.cache.get(panel.channel_id) ??
    await guild.channels
      .fetch(panel.channel_id)
      .catch(() => null);

  if (!channel?.isTextBased()) {
    return;
  }

  const message = await channel.messages
    .fetch(panel.message_id)
    .catch(() => null);

  if (!message) {
    return;
  }

  const options = await getPanelOptions(panel.id);

  await message.edit({
    embeds: [buildPanelEmbed(panel)],
    components: buildPanelComponents(options)
  });
}

async function handleCreate(
  interaction: ChatInputCommandInteraction
): Promise<void> {
  if (
    !interaction.guildId ||
    !interaction.guild
  ) {
    return;
  }

  const role = await resolveSelectedRole(interaction);

  if (!role) {
    await respond(
      interaction,
      "❌ No se pudo encontrar el rol seleccionado."
    );

    return;
  }

  const validation = canManageRole(
    interaction.guild,
    role
  );

  if (!validation.allowed) {
    await respond(
      interaction,
      `❌ ${validation.reason}`
    );

    return;
  }

  const channel = await resolveTextChannel(interaction);

  if (!channel || !("send" in channel)) {
    await respond(
      interaction,
      "❌ Este comando debe ejecutarse en un canal de texto."
    );

    return;
  }

  const title = interaction.options.getString(
    "titulo",
    true
  );

  const description =
    interaction.options.getString("descripcion");

  const label =
    interaction.options.getString("etiqueta") ??
    role.name;

  const emoji =
    interaction.options.getString("emoji");

  await interaction.deferReply({
    ephemeral: true
  });

  const panelId = await createPanelRecord({
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    title,
    description,
    createdBy: interaction.user.id
  });

  await addPanelOption({
    panelId,
    roleId: role.id,
    label,
    emoji
  });

  const panel = await getPanel(
    panelId,
    interaction.guildId
  );

  if (!panel) {
    throw new Error(
      "No se pudo recuperar el panel creado."
    );
  }

  const options = await getPanelOptions(panelId);

  const message = await channel.send({
    embeds: [buildPanelEmbed(panel)],
    components: buildPanelComponents(options)
  });

  await savePanelMessageId(
    panelId,
    message.id
  );

  await addAuditLog({
    guildId: interaction.guildId,
    actorId: interaction.user.id,
    action: "role_panel_created",
    targetType: "role_panel",
    targetId: panelId,
    metadata: {
      channelId: interaction.channelId,
      messageId: message.id,
      roleId: role.id,
      title
    }
  });

  await respond(
    interaction,
    `✅ Panel creado correctamente. ID del panel: \`${panelId}\`.`
  );
}

async function handleAddOption(
  interaction: ChatInputCommandInteraction,
  client: Client
): Promise<void> {
  if (
    !interaction.guildId ||
    !interaction.guild
  ) {
    return;
  }

  const panelId = interaction.options.getString(
    "panel_id",
    true
  );

  if (!/^\d+$/.test(panelId)) {
    await respond(
      interaction,
      "❌ El ID del panel no es válido."
    );

    return;
  }

  const panel = await getPanel(
    panelId,
    interaction.guildId
  );

  if (!panel?.enabled) {
    await respond(
      interaction,
      "❌ No existe un panel activo con ese ID."
    );

    return;
  }

  const role = await resolveSelectedRole(interaction);

  if (!role) {
    await respond(
      interaction,
      "❌ No se pudo encontrar el rol seleccionado."
    );

    return;
  }

  const validation = canManageRole(
    interaction.guild,
    role
  );

  if (!validation.allowed) {
    await respond(
      interaction,
      `❌ ${validation.reason}`
    );

    return;
  }

  const label =
    interaction.options.getString("etiqueta") ??
    role.name;

  const emoji =
    interaction.options.getString("emoji");

  await addPanelOption({
    panelId,
    roleId: role.id,
    label,
    emoji
  });

  await refreshPanelMessage(
    client,
    panelId
  );

  await addAuditLog({
    guildId: interaction.guildId,
    actorId: interaction.user.id,
    action: "role_panel_option_added",
    targetType: "role",
    targetId: role.id,
    metadata: {
      panelId,
      roleName: role.name
    }
  });

  await respond(
    interaction,
    `✅ ${role} fue añadido al panel \`${panelId}\`.`
  );
}

async function handleList(
  interaction: ChatInputCommandInteraction
): Promise<void> {
  if (!interaction.guildId) {
    return;
  }

  const panels = await listPanels(
    interaction.guildId
  );

  if (panels.length === 0) {
    await respond(
      interaction,
      "No hay paneles de roles activos en este servidor."
    );

    return;
  }

  const lines = panels.map((panel) => {
    const location = panel.message_id
      ? `<#${panel.channel_id}> — [Abrir mensaje](https://discord.com/channels/${panel.guild_id}/${panel.channel_id}/${panel.message_id})`
      : `<#${panel.channel_id}> — mensaje pendiente`;

    return `• **${panel.title}** — ID \`${panel.id}\`\n  ${location}`;
  });

  await respond(
    interaction,
    `**Paneles de roles activos:**\n\n${lines.join("\n\n")}`
  );
}

async function handleDelete(
  interaction: ChatInputCommandInteraction
): Promise<void> {
  if (!interaction.guildId) {
    return;
  }

  const panelId = interaction.options.getString(
    "panel_id",
    true
  );

  if (!/^\d+$/.test(panelId)) {
    await respond(
      interaction,
      "❌ El ID del panel no es válido."
    );

    return;
  }

  const panel = await getPanel(
    panelId,
    interaction.guildId
  );

  if (!panel?.enabled) {
    await respond(
      interaction,
      "❌ No existe un panel activo con ese ID."
    );

    return;
  }

  await disablePanel(
    panelId,
    interaction.guildId
  );

  await addAuditLog({
    guildId: interaction.guildId,
    actorId: interaction.user.id,
    action: "role_panel_disabled",
    targetType: "role_panel",
    targetId: panelId
  });

  await respond(
    interaction,
    `✅ El panel \`${panelId}\` fue desactivado. Puedes eliminar manualmente su mensaje de Discord.`
  );
}

async function handlePanelCommand(
  interaction: ChatInputCommandInteraction,
  client: Client
): Promise<void> {
  if (
    !interaction.memberPermissions?.has(
      PermissionFlagsBits.Administrator
    )
  ) {
    await respond(
      interaction,
      "❌ Solo los administradores pueden configurar paneles de roles."
    );

    return;
  }

  if (!await requireAuthorizedGuild(interaction)) {
    return;
  }

  const subcommand =
    interaction.options.getSubcommand();

  if (subcommand === "crear") {
    await handleCreate(interaction);
    return;
  }

  if (subcommand === "agregar") {
    await handleAddOption(interaction, client);
    return;
  }

  if (subcommand === "listar") {
    await handleList(interaction);
    return;
  }

  if (subcommand === "eliminar") {
    await handleDelete(interaction);
  }
}

async function handleRoleButton(
  interaction: ButtonInteraction
): Promise<void> {
  const parsed = parseCustomId(
    interaction.customId
  );

  if (
    !parsed ||
    !interaction.guild ||
    !interaction.guildId
  ) {
    return;
  }

  const authorized = await isGuildWhitelisted(
    interaction.guildId
  );

  if (!authorized) {
    await respond(
      interaction,
      "❌ Este servidor no está autorizado para utilizar VEXEN."
    );

    return;
  }

  const panel = await getPanel(
    parsed.panelId,
    interaction.guildId
  );

  if (!panel?.enabled) {
    await respond(
      interaction,
      "❌ Este panel ya no está activo."
    );

    return;
  }

  const member = await interaction.guild.members
    .fetch(interaction.user.id)
    .catch(() => null);

  if (!member) {
    await respond(
      interaction,
      "❌ No se pudo comprobar tu cuenta dentro del servidor."
    );

    return;
  }

  const role =
    interaction.guild.roles.cache.get(parsed.roleId) ??
    await interaction.guild.roles
      .fetch(parsed.roleId)
      .catch(() => null);

  if (!role) {
    await respond(
      interaction,
      "❌ Este rol ya no existe."
    );

    return;
  }

  const validation = canManageRole(
    interaction.guild,
    role
  );

  if (!validation.allowed) {
    await respond(
      interaction,
      `❌ ${validation.reason}`
    );

    return;
  }

  const alreadyHasRole =
    member.roles.cache.has(role.id);

  if (alreadyHasRole) {
    await member.roles.remove(
      role,
      "Rol retirado mediante un panel de VEXEN"
    );

    await addAuditLog({
      guildId: interaction.guildId,
      actorId: interaction.user.id,
      action: "self_role_removed",
      targetType: "role",
      targetId: role.id,
      metadata: {
        panelId: parsed.panelId,
        roleName: role.name
      }
    });

    await respond(
      interaction,
      `➖ Se retiró el rol ${role}.`
    );

    return;
  }

  await member.roles.add(
    role,
    "Rol asignado mediante un panel de VEXEN"
  );

  await addAuditLog({
    guildId: interaction.guildId,
    actorId: interaction.user.id,
    action: "self_role_added",
    targetType: "role",
    targetId: role.id,
    metadata: {
      panelId: parsed.panelId,
      roleName: role.name
    }
  });

  await respond(
    interaction,
    `✅ Recibiste el rol ${role}.`
  );
}

export function registerRolePanelModule(
  client: Client,
  options: RolePanelModuleOptions
): void {
  // /panelroles se registra desde commandSurface.ts; aquí solo vive su handler.

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (
        interaction.isChatInputCommand() &&
        interaction.commandName === "panelroles"
      ) {
        await handlePanelCommand(
          interaction,
          client
        );

        return;
      }

      if (
        interaction.isButton() &&
        isRolePanelCustomId(interaction.customId)
      ) {
        await handleRoleButton(interaction);
      }
    } catch (error) {
      console.error(
        "[VEXEN ROLES] Error procesando una interacción:",
        error
      );

      await respond(
        interaction as
          | ChatInputCommandInteraction
          | ButtonInteraction,
        "❌ Ocurrió un error procesando el panel de roles."
      ).catch(() => undefined);
    }
  });
}
