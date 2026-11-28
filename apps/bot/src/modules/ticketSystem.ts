import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  Events,
  Guild,
  GuildMember,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  type ChatInputCommandInteraction,
  type Message,
  type TextChannel
} from "discord.js";

import {
  addAuditLog,
  addControlEvent,
  getDatabasePool,
  getTicketsDatabaseSchema,
  getVerificationDatabaseSchema
} from "@vexmod/database";

type TicketOptions = {
  mainGuildId: string | null;
  intervalMs?: number;
};

type TicketActionRow = {
  id: string;
  guild_id: string;
  actor_id: string;
  action_type: "send_message" | "close_ticket" | "publish_panel";
  ticket_id: string | null;
  payload: Record<string, any>;
};

function schemaIdentifier(): string {
  const schema = getTicketsDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

function verificationSchemaIdentifier(): string {
  const schema = getVerificationDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

function isOwnerStaff(member: GuildMember): boolean {
  return member.id === member.guild.ownerId || member.roles.cache.some(
    (role) => role.name.trim().toUpperCase() === "OWNER"
  );
}

function canManageTicket(member: GuildMember, staffRoleId: string): boolean {
  return isOwnerStaff(member) || member.roles.cache.has(staffRoleId);
}

async function verifiedRoleIds(guildId: string): Promise<Set<string>> {
  const database = getDatabasePool();
  const schema = verificationSchemaIdentifier();
  const result = await database.query<{ role_id: string }>(
    `
      SELECT verified_role_id::TEXT AS role_id
      FROM ${schema}.role_transfers
      WHERE guild_id = $1
      UNION
      SELECT role_id::TEXT AS role_id
      FROM ${schema}.additional_roles
      WHERE guild_id = $1
    `,
    [guildId]
  );
  return new Set(result.rows.map((row) => String(row.role_id)));
}

async function memberCanOpenCategory(
  member: GuildMember,
  accessRoleId: string | null
): Promise<boolean> {
  if (isOwnerStaff(member)) return true;
  if (accessRoleId === member.guild.id) return true;
  if (accessRoleId) return member.roles.cache.has(accessRoleId);
  const verified = await verifiedRoleIds(member.guild.id);
  return [...verified].some((roleId) => member.roles.cache.has(roleId));
}

type TicketPanelConfig = {
  pre_message?: string | null;
  embed_title?: string | null;
  embed_description?: string | null;
  embed_color?: number | null;
  author_text?: string | null;
  footer_text?: string | null;
  thumbnail_url?: string | null;
  image_url?: string | null;
  button_label?: string | null;
  button_emoji?: string | null;
  button_style?: string | null;
};

function resolveButtonStyle(value: string | null | undefined): ButtonStyle {
  if (value === "secondary") return ButtonStyle.Secondary;
  if (value === "success") return ButtonStyle.Success;
  if (value === "danger") return ButtonStyle.Danger;
  return ButtonStyle.Primary;
}

function ticketPanelEmbed(config: TicketPanelConfig = {}): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setTitle(config.embed_title || "VEXEN • CENTRO DE SOPORTE")
    .setDescription(config.embed_description || "Pulsa **Abrir ticket** para consultar las categorías de soporte disponibles para tu cuenta.")
    .setColor(Number(config.embed_color ?? 0x5865f2));
  if (config.author_text) embed.setAuthor({ name: String(config.author_text).slice(0, 256) });
  if (config.footer_text) embed.setFooter({ text: String(config.footer_text).slice(0, 2048) });
  if (config.thumbnail_url) embed.setThumbnail(String(config.thumbnail_url));
  if (config.image_url) embed.setImage(String(config.image_url));
  return embed;
}

function ticketPanelComponents(config: TicketPanelConfig = {}) {
  const button = new ButtonBuilder()
    .setCustomId("vexen_ticket_open")
    .setLabel(String(config.button_label || "Abrir ticket").slice(0, 80))
    .setStyle(resolveButtonStyle(config.button_style));
  if (config.button_emoji) button.setEmoji(String(config.button_emoji));
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(button)];
}

function resolvedComponents() {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId("vexen_ticket_user_resolved")
        .setLabel("Mi problema fue resuelto")
        .setEmoji("✅")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId("vexen_ticket_staff_close")
        .setLabel("Cerrar ticket")
        .setEmoji("🔒")
        .setStyle(ButtonStyle.Secondary)
    )
  ];
}

async function emitTicketEvent(
  guildId: string,
  ticketId: string | null,
  eventType: string,
  payload: Record<string, unknown> = {}
) {
  await addControlEvent({
    guildId,
    topic: "tickets",
    entityId: ticketId,
    eventType,
    payload
  });
}

async function markFirstStaffResponse(
  guild: Guild,
  ticketId: string,
  userId: string,
  channel: TextChannel
): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const result = await database.query<{ resolution_prompt_sent: boolean }>(
    `
      UPDATE ${schema}.tickets
      SET staff_response_at = COALESCE(staff_response_at, NOW()),
          resolution_prompt_sent = TRUE,
          updated_at = NOW()
      WHERE ticket_id = $1
        AND guild_id = $2
        AND status = 'open'
        AND resolution_prompt_sent = FALSE
      RETURNING resolution_prompt_sent
    `,
    [ticketId, guild.id]
  );
  if ((result.rowCount ?? 0) > 0) {
    await channel.send({
      content: `<@${userId}>, cuando tu consulta quede solucionada puedes cerrarla desde aquí:`,
      components: resolvedComponents(),
      allowedMentions: { users: [userId] }
    }).catch(() => undefined);
  }
}

async function closeTicket(
  guild: Guild,
  ticketId: string,
  actorId: string,
  outcome: string,
  note: string
): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const result = await database.query<any>(
    `
      UPDATE ${schema}.tickets
      SET status = 'closed',
          closed_at = NOW(),
          closed_by = $3,
          close_outcome = $4,
          close_note = $5,
          updated_at = NOW()
      WHERE guild_id = $1 AND ticket_id = $2 AND status = 'open'
      RETURNING *
    `,
    [guild.id, ticketId, actorId, outcome.slice(0, 64), note.slice(0, 1500)]
  );
  const ticket = result.rows[0];
  if (!ticket) throw new Error("El ticket ya está cerrado.");

  await database.query(
    `
      INSERT INTO ${schema}.messages (
        ticket_id,guild_id,author_id,author_name,author_kind,origin,content,attachments
      ) VALUES ($1,$2,$3,'Sistema VEXEN','system','system',$4,'[]'::jsonb)
    `,
    [ticketId, guild.id, actorId, `Ticket cerrado · ${outcome}${note ? ` · ${note}` : ""}`]
  );

  const settingsResult = await database.query<any>(
    `SELECT log_channel_id FROM ${schema}.settings WHERE guild_id=$1 LIMIT 1`,
    [guild.id]
  );
  const logChannelId = settingsResult.rows[0]?.log_channel_id
    ? String(settingsResult.rows[0].log_channel_id)
    : null;
  if (logChannelId) {
    const logChannel: any = guild.channels.cache.get(logChannelId) ?? await guild.channels.fetch(logChannelId).catch(() => null);
    if (logChannel?.isTextBased?.()) {
      await logChannel.send({
        embeds: [
          new EmbedBuilder()
            .setTitle(`🔒 Ticket #${ticketId} cerrado`)
            .addFields(
              { name: "Usuario", value: `<@${ticket.user_id}>`, inline: true },
              { name: "Categoría", value: String(ticket.category_name), inline: true },
              { name: "Resultado", value: outcome || "Sin especificar", inline: true },
              { name: "Cerrado por", value: `<@${actorId}>`, inline: true },
              { name: "Nota", value: note || "Sin nota", inline: false }
            )
            .setColor(0x5865f2)
            .setTimestamp()
        ]
      }).catch(() => undefined);
    }
  }

  const channelId = ticket.channel_id ? String(ticket.channel_id) : null;
  if (channelId) {
    const channel: any = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
    if (channel?.isTextBased?.()) {
      await channel.send({
        embeds: [
          new EmbedBuilder()
            .setTitle("Ticket cerrado")
            .setDescription(note || "El equipo de soporte ha cerrado este ticket.")
            .setColor(0x5865f2)
            .setFooter({ text: `Resultado: ${outcome}` })
        ]
      }).catch(() => undefined);
      setTimeout(() => {
        void channel.delete("VEXEN Control · ticket cerrado").catch(() => undefined);
      }, 5000);
    }
  }

  await emitTicketEvent(guild.id, ticketId, "ticket_closed", { actorId, outcome, note });
  await addAuditLog({
    guildId: guild.id,
    actorId,
    action: "ticket_closed",
    targetType: "ticket",
    targetId: ticketId,
    metadata: { outcome, note }
  });
}

async function handleOpenTicket(interaction: any): Promise<void> {
  if (!interaction.inGuild() || !interaction.member || !(interaction.member instanceof GuildMember)) return;
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const [categories, settings] = await Promise.all([
    database.query<any>(
      `SELECT * FROM ${schema}.categories WHERE guild_id=$1 ORDER BY created_at ASC LIMIT 25`,
      [interaction.guildId]
    ),
    database.query<any>(
      `SELECT selector_delete_after_seconds FROM ${schema}.settings WHERE guild_id=$1 LIMIT 1`,
      [interaction.guildId]
    )
  ]);
  const available: any[] = [];
  for (const category of categories.rows) {
    if (await memberCanOpenCategory(
      interaction.member,
      category.access_role_id == null ? null : String(category.access_role_id)
    )) {
      available.push(category);
    }
  }
  if (available.length === 0) {
    await interaction.reply({ content: "ℹ️ No tienes categorías de tickets disponibles para tus roles actuales.", ephemeral: true });
    return;
  }
  const menu = new StringSelectMenuBuilder()
    .setCustomId("vexen_ticket_category")
    .setPlaceholder("Selecciona una categoría de soporte")
    .addOptions(available.map((row) => ({
      label: String(row.name).slice(0, 100),
      value: String(row.category_key),
      description: String(row.description).slice(0, 100),
      emoji: row.emoji || undefined
    })));
  await interaction.reply({
    content: "🎫 Selecciona la categoría que corresponda a tu consulta:",
    components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)],
    ephemeral: true
  });
  const deleteAfterSeconds = Math.max(15, Math.min(900, Number(settings.rows[0]?.selector_delete_after_seconds ?? 120)));
  setTimeout(() => {
    void interaction.deleteReply().catch(() => undefined);
  }, deleteAfterSeconds * 1000);
}

async function handleCategorySelection(interaction: any): Promise<void> {
  if (!interaction.inGuild() || !interaction.member || !(interaction.member instanceof GuildMember)) return;
  await interaction.deferReply({ ephemeral: true });
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const key = String(interaction.values?.[0] ?? "");
  const categoryResult = await database.query<any>(
    `SELECT * FROM ${schema}.categories WHERE guild_id=$1 AND category_key=$2 LIMIT 1`,
    [interaction.guildId, key]
  );
  const category = categoryResult.rows[0];
  if (!category || !(await memberCanOpenCategory(interaction.member, category.access_role_id == null ? null : String(category.access_role_id)))) {
    await interaction.editReply("❌ Esa categoría no está disponible para tu cuenta.");
    return;
  }
  const settingsResult = await database.query<any>(
    `SELECT * FROM ${schema}.settings WHERE guild_id=$1 LIMIT 1`,
    [interaction.guildId]
  );
  const parentId = settingsResult.rows[0]?.parent_category_id
    ? String(settingsResult.rows[0].parent_category_id)
    : null;
  const parent: any = parentId
    ? interaction.guild.channels.cache.get(parentId) ?? await interaction.guild.channels.fetch(parentId).catch(() => null)
    : null;
  if (!parent || parent.type !== ChannelType.GuildCategory) {
    await interaction.editReply("❌ El sistema de tickets todavía no tiene una categoría de destino válida.");
    return;
  }
  const staffRole = interaction.guild.roles.cache.get(String(category.staff_role_id));
  const botMember = interaction.guild.members.me;
  if (!staffRole || !botMember) {
    await interaction.editReply("❌ La categoría de soporte no está configurada correctamente.");
    return;
  }

  let ticketId: string;
  try {
    const reserved = await database.query<{ ticket_id: string }>(
      `
        INSERT INTO ${schema}.tickets (
          guild_id,user_id,category_key,category_name,staff_role_id,status,updated_at
        ) VALUES ($1,$2,$3,$4,$5,'opening',NOW())
        RETURNING ticket_id::TEXT
      `,
      [interaction.guildId, interaction.user.id, key, category.name, category.staff_role_id]
    );
    ticketId = reserved.rows[0]!.ticket_id;
  } catch (error: any) {
    if (error?.code === "23505") {
      await interaction.editReply("❌ Ya tienes un ticket abierto. Ciérralo antes de crear otro.");
      return;
    }
    throw error;
  }

  try {
    const channel = await interaction.guild.channels.create({
      name: `ticket-${ticketId}`,
      type: ChannelType.GuildText,
      parent: parent.id,
      topic: `Ticket VEXEN #${ticketId} • ${key}`,
      permissionOverwrites: [
        { id: interaction.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] },
        { id: staffRole.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] },
        { id: botMember.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ManageWebhooks] }
      ],
      reason: `Ticket VEXEN solicitado por ${interaction.user.id}`
    });
    await database.query(
      `UPDATE ${schema}.tickets SET channel_id=$2,status='open',updated_at=NOW() WHERE ticket_id=$1`,
      [ticketId, channel.id]
    );
    await channel.send({
      content: `${interaction.user} ${staffRole}`,
      embeds: [
        new EmbedBuilder()
          .setTitle(`🎟️ Ticket #${ticketId} • ${category.name}`)
          .setDescription(`Hola ${interaction.user}. Describe tu consulta con el mayor detalle posible.\n\nEl equipo ${staffRole} atenderá este ticket.`)
          .setColor(0x5865f2)
      ],
      allowedMentions: { users: [interaction.user.id], roles: [staffRole.id] }
    });
    await emitTicketEvent(interaction.guildId, ticketId, "ticket_opened", { userId: interaction.user.id, channelId: channel.id, categoryKey: key });
    await interaction.editReply(`✅ Ticket creado: ${channel}`);
  } catch (error) {
    await database.query(`UPDATE ${schema}.tickets SET status='failed',updated_at=NOW() WHERE ticket_id=$1`, [ticketId]);
    await emitTicketEvent(interaction.guildId, ticketId, "ticket_failed", { reason: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

async function recordDiscordMessage(message: Message): Promise<void> {
  if (!message.guild || message.author.bot || message.webhookId) return;
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const result = await database.query<any>(
    `SELECT * FROM ${schema}.tickets WHERE guild_id=$1 AND channel_id=$2 AND status='open' LIMIT 1`,
    [message.guild.id, message.channel.id]
  );
  const ticket = result.rows[0];
  if (!ticket) return;
  const member = message.member;
  const isStaff = Boolean(member && canManageTicket(member, String(ticket.staff_role_id)) && message.author.id !== String(ticket.user_id));
  const attachments = [...message.attachments.values()].map((attachment) => ({
    id: attachment.id,
    filename: attachment.name,
    url: attachment.url,
    contentType: attachment.contentType,
    size: attachment.size
  }));
  await database.query(
    `
      INSERT INTO ${schema}.messages (
        ticket_id,guild_id,discord_message_id,author_id,author_name,avatar_url,
        author_kind,origin,content,attachments,reply_to_discord_message_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,'discord',$8,$9::jsonb,$10)
      ON CONFLICT (discord_message_id) DO NOTHING
    `,
    [
      ticket.ticket_id,
      message.guild.id,
      message.id,
      message.author.id,
      message.member?.displayName ?? message.author.globalName ?? message.author.username,
      message.author.displayAvatarURL({ size: 256 }),
      isStaff ? "staff" : "user",
      message.content ?? "",
      JSON.stringify(attachments),
      message.reference?.messageId ?? null
    ]
  );
  await database.query(`UPDATE ${schema}.tickets SET updated_at=NOW() WHERE ticket_id=$1`, [ticket.ticket_id]);
  if (isStaff && message.channel.type === ChannelType.GuildText) {
    await markFirstStaffResponse(message.guild, String(ticket.ticket_id), String(ticket.user_id), message.channel);
  }
  await emitTicketEvent(message.guild.id, String(ticket.ticket_id), "message_created", { discordMessageId: message.id, authorId: message.author.id, origin: "discord" });
}


async function backfillOpenTicketMessages(client: Client, guildId: string): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const guild = client.guilds.cache.get(guildId) ?? await client.guilds.fetch(guildId);
  const result = await database.query<{ ticket_id: string; channel_id: string }>(
    `
      SELECT ticket_id::TEXT, channel_id::TEXT
      FROM ${schema}.tickets
      WHERE guild_id=$1 AND status='open' AND channel_id IS NOT NULL
      ORDER BY created_at ASC
      LIMIT 100
    `,
    [guildId]
  );

  for (const ticket of result.rows) {
    const channel: any = guild.channels.cache.get(String(ticket.channel_id))
      ?? await guild.channels.fetch(String(ticket.channel_id)).catch(() => null);
    if (!channel || channel.type !== ChannelType.GuildText || typeof channel.messages?.fetch !== "function") continue;

    let before: string | undefined;
    let scanned = 0;
    while (scanned < 300) {
      const batch: any = await channel.messages.fetch({ limit: Math.min(100, 300 - scanned), before }).catch(() => null);
      if (!batch || batch.size === 0) break;
      const messages = [...batch.values()].sort(
        (a: Message, b: Message) => a.createdTimestamp - b.createdTimestamp
      );
      for (const message of messages) {
        await recordDiscordMessage(message).catch(() => undefined);
      }
      scanned += batch.size;
      const oldest: Message | undefined = [...batch.values()].sort(
        (a: Message, b: Message) => a.createdTimestamp - b.createdTimestamp
      )[0];
      before = oldest?.id;
      if (!before || batch.size < 100) break;
    }
  }
}

async function sendControlMessage(client: Client, action: TicketActionRow): Promise<Record<string, unknown>> {
  if (!action.ticket_id) throw new Error("Falta el ticket objetivo.");
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const guild = client.guilds.cache.get(action.guild_id) ?? await client.guilds.fetch(action.guild_id);
  const ticketResult = await database.query<any>(
    `SELECT * FROM ${schema}.tickets WHERE guild_id=$1 AND ticket_id=$2 AND status='open' LIMIT 1`,
    [action.guild_id, action.ticket_id]
  );
  const ticket = ticketResult.rows[0];
  if (!ticket) throw new Error("El ticket ya no está abierto.");
  const actor = await guild.members.fetch(action.actor_id);
  if (!canManageTicket(actor, String(ticket.staff_role_id))) throw new Error("Ya no tienes acceso a esta categoría de ticket.");
  const channel: any = ticket.channel_id
    ? guild.channels.cache.get(String(ticket.channel_id)) ?? await guild.channels.fetch(String(ticket.channel_id))
    : null;
  if (!channel || channel.type !== ChannelType.GuildText) throw new Error("El canal del ticket ya no existe.");

  const webhooks = await channel.fetchWebhooks();
  let webhook = webhooks.find((item: any) => item.owner?.id === client.user?.id && item.name === "VEXEN CONTROL STAFF");
  if (!webhook) {
    webhook = await channel.createWebhook({ name: "VEXEN CONTROL STAFF", reason: "Respuestas de VEXEN Control con identidad visual del Staff" });
  }
  const attachments = Array.isArray(action.payload.attachments) ? action.payload.attachments : [];
  const files = attachments.map((item: any) => ({
    attachment: Buffer.from(String(item.dataBase64 ?? ""), "base64"),
    name: String(item.filename ?? "archivo").slice(0, 120)
  }));
  const sent = await webhook.send({
    content: String(action.payload.content ?? "") || undefined,
    username: actor.displayName.slice(0, 80),
    avatarURL: actor.displayAvatarURL({ size: 256 }),
    files,
    allowedMentions: { parse: [] }
  });
  const storedAttachments = [...sent.attachments.values()].map((attachment) => ({
    id: attachment.id,
    filename: attachment.name,
    url: attachment.url,
    contentType: attachment.contentType,
    size: attachment.size
  }));
  await database.query(
    `
      INSERT INTO ${schema}.messages (
        ticket_id,guild_id,discord_message_id,author_id,author_name,avatar_url,
        author_kind,origin,content,attachments,reply_to_discord_message_id
      ) VALUES ($1,$2,$3,$4,$5,$6,'staff','control',$7,$8::jsonb,$9)
      ON CONFLICT (discord_message_id) DO NOTHING
    `,
    [
      action.ticket_id,
      action.guild_id,
      sent.id,
      actor.id,
      actor.displayName,
      actor.displayAvatarURL({ size: 256 }),
      String(action.payload.content ?? ""),
      JSON.stringify(storedAttachments),
      action.payload.replyToDiscordMessageId || null
    ]
  );
  await database.query(`UPDATE ${schema}.tickets SET updated_at=NOW() WHERE ticket_id=$1`, [action.ticket_id]);
  await markFirstStaffResponse(guild, action.ticket_id, String(ticket.user_id), channel);
  await emitTicketEvent(action.guild_id, action.ticket_id, "message_created", { discordMessageId: sent.id, authorId: actor.id, origin: "control" });
  return { discordMessageId: sent.id };
}

async function publishTicketPanel(client: Client, action: TicketActionRow): Promise<Record<string, unknown>> {
  const guild = client.guilds.cache.get(action.guild_id) ?? await client.guilds.fetch(action.guild_id);
  const actor = await guild.members.fetch(action.actor_id);
  if (!isOwnerStaff(actor)) throw new Error("Solo OWNER puede publicar el panel de tickets.");
  const channelId = String(action.payload.channelId ?? "");
  const channel: any = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId);
  if (!channel?.isTextBased?.()) throw new Error("El canal elegido no admite mensajes.");
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const categoryCount = await database.query(
    `SELECT 1 FROM ${schema}.categories WHERE guild_id=$1 LIMIT 1`,
    [guild.id]
  );
  if ((categoryCount.rowCount ?? 0) === 0) throw new Error("Configura al menos una categoría de tickets.");
  const configuredLocation = await database.query<any>(
    `SELECT parent_category_id FROM ${schema}.settings WHERE guild_id=$1 LIMIT 1`,
    [guild.id]
  );
  if (!configuredLocation.rows[0]?.parent_category_id) {
    throw new Error("Configura primero la categoría donde se crearán los tickets.");
  }
  const existing = await database.query<any>(
    `SELECT panel_channel_id,panel_message_id FROM ${schema}.settings WHERE guild_id=$1 LIMIT 1`,
    [guild.id]
  );
  const panelConfigResult = await database.query<TicketPanelConfig>(
    `SELECT * FROM ${schema}.panel_config WHERE guild_id=$1 LIMIT 1`,
    [guild.id]
  );
  const panelConfig = panelConfigResult.rows[0] ?? {};
  const panelPayload = {
    content: panelConfig.pre_message ? String(panelConfig.pre_message) : undefined,
    embeds: [ticketPanelEmbed(panelConfig)],
    components: ticketPanelComponents(panelConfig)
  };
  const previousChannelId = existing.rows[0]?.panel_channel_id ? String(existing.rows[0].panel_channel_id) : null;
  const previousMessageId = existing.rows[0]?.panel_message_id ? String(existing.rows[0].panel_message_id) : null;
  let message: any = null;
  if (previousChannelId === channel.id && previousMessageId && typeof channel.messages?.fetch === "function") {
    message = await channel.messages.fetch(previousMessageId).catch(() => null);
    if (message) {
      await message.edit(panelPayload);
    }
  }
  if (!message) {
    message = await channel.send(panelPayload);
    if (previousChannelId && previousMessageId && previousChannelId !== channel.id) {
      const previousChannel: any = guild.channels.cache.get(previousChannelId) ?? await guild.channels.fetch(previousChannelId).catch(() => null);
      if (previousChannel?.isTextBased?.() && typeof previousChannel.messages?.fetch === "function") {
        const previousMessage = await previousChannel.messages.fetch(previousMessageId).catch(() => null);
        await previousMessage?.delete().catch(() => undefined);
      }
    }
  }
  await database.query(
    `
      INSERT INTO ${schema}.settings (guild_id,panel_channel_id,panel_message_id,configured_by,updated_at)
      VALUES ($1,$2,$3,$4,NOW())
      ON CONFLICT (guild_id) DO UPDATE SET
        panel_channel_id=EXCLUDED.panel_channel_id,
        panel_message_id=EXCLUDED.panel_message_id,
        configured_by=EXCLUDED.configured_by,
        updated_at=NOW()
    `,
    [guild.id, channel.id, message.id, actor.id]
  );
  await emitTicketEvent(guild.id, null, "panel_published", { channelId: channel.id, messageId: message.id });
  return { channelId: channel.id, messageId: message.id };
}

async function processAction(client: Client, action: TicketActionRow): Promise<Record<string, unknown>> {
  if (action.action_type === "send_message") return sendControlMessage(client, action);
  if (action.action_type === "publish_panel") return publishTicketPanel(client, action);
  if (action.action_type === "close_ticket") {
    if (!action.ticket_id) throw new Error("Falta el ticket objetivo.");
    const guild = client.guilds.cache.get(action.guild_id) ?? await client.guilds.fetch(action.guild_id);
    const database = getDatabasePool();
    const schema = schemaIdentifier();
    const ticketResult = await database.query<any>(`SELECT staff_role_id FROM ${schema}.tickets WHERE guild_id=$1 AND ticket_id=$2 LIMIT 1`, [action.guild_id, action.ticket_id]);
    const ticket = ticketResult.rows[0];
    if (!ticket) throw new Error("Ticket no encontrado.");
    const actor = await guild.members.fetch(action.actor_id);
    if (!canManageTicket(actor, String(ticket.staff_role_id))) throw new Error("Ya no tienes permiso para cerrar este ticket.");
    await closeTicket(guild, action.ticket_id, actor.id, String(action.payload.outcome ?? "resolved"), String(action.payload.note ?? ""));
    return { closed: true };
  }
  throw new Error("Acción de tickets no compatible.");
}


async function handleTicketCommand(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.inCachedGuild()) return;
  const database=getDatabasePool(); const schema=schemaIdentifier();
  const sub=interaction.options.getSubcommand();
  if (sub === "listar") {
    const rows=await database.query<any>(`SELECT ticket_id::TEXT,category_name,user_id::TEXT,staff_role_id::TEXT,staff_response_at,created_at FROM ${schema}.tickets WHERE guild_id=$1 AND status='open' ORDER BY created_at ASC LIMIT 25`,[interaction.guildId]);
    const visible=rows.rows.filter((row:any)=>canManageTicket(interaction.member,String(row.staff_role_id)));
    const lines=visible.map((row:any)=>`• **#${row.ticket_id}** · ${row.category_name} · <@${row.user_id}> · ${row.staff_response_at ? "En proceso" : "Sin responder"}`);
    await interaction.reply({content:lines.length ? `**Tickets abiertos:**\n${lines.join("\n")}` : "No hay tickets abiertos disponibles para ti.",ephemeral:true});
    return;
  }
  const ticketResult=await database.query<any>(`SELECT * FROM ${schema}.tickets WHERE guild_id=$1 AND channel_id=$2 AND status='open' LIMIT 1`,[interaction.guildId,interaction.channelId]);
  const ticket=ticketResult.rows[0];
  if (!ticket) { await interaction.reply({content:"❌ Este canal no corresponde a un ticket abierto.",ephemeral:true}); return; }
  if (!canManageTicket(interaction.member,String(ticket.staff_role_id))) { await interaction.reply({content:"❌ No perteneces al equipo Staff asignado a este ticket.",ephemeral:true}); return; }
  if (sub === "info") {
    await interaction.reply({content:`**Ticket #${ticket.ticket_id}**\nUsuario: <@${ticket.user_id}>\nCategoría: **${ticket.category_name}**\nStaff: <@&${ticket.staff_role_id}>\nEstado: ${ticket.staff_response_at ? "En proceso" : "Sin responder"}\nCreado: <t:${Math.floor(new Date(ticket.created_at).getTime()/1000)}:R>`,ephemeral:true});
    return;
  }
  if (sub === "cerrar") {
    await interaction.deferReply({ephemeral:true});
    const outcome=interaction.options.getString("resultado",true);
    const note=interaction.options.getString("nota") ?? "Cerrado desde Discord por el Staff.";
    await closeTicket(interaction.guild,String(ticket.ticket_id),interaction.user.id,outcome,note);
    await interaction.editReply(`✅ Ticket #${ticket.ticket_id} cerrado.`);
  }
}

export function startTicketSystem(client: Client, options: TicketOptions): () => void {
  const onInteraction = async (interaction: any) => {
    if (!interaction.inGuild() || (options.mainGuildId && interaction.guildId !== options.mainGuildId)) return;
    if (interaction.isChatInputCommand?.() && interaction.commandName === "ticket") {
      await handleTicketCommand(interaction);
      return;
    }
    try {
      if (interaction.isButton() && interaction.customId === "vexen_ticket_open") {
        await handleOpenTicket(interaction);
      } else if (interaction.isStringSelectMenu() && interaction.customId === "vexen_ticket_category") {
        await handleCategorySelection(interaction);
      } else if (interaction.isButton() && interaction.customId === "vexen_ticket_user_resolved") {
        const database = getDatabasePool();
        const schema = schemaIdentifier();
        const result = await database.query<any>(`SELECT * FROM ${schema}.tickets WHERE guild_id=$1 AND channel_id=$2 AND status='open' LIMIT 1`, [interaction.guildId, interaction.channelId]);
        const ticket = result.rows[0];
        if (!ticket || String(ticket.user_id) !== interaction.user.id) {
          await interaction.reply({ content: "❌ Solo el autor del ticket puede usar este botón.", ephemeral: true });
          return;
        }
        await interaction.deferReply({ ephemeral: true });
        await closeTicket(interaction.guild, String(ticket.ticket_id), interaction.user.id, "resolved_by_user", "El usuario confirmó que su problema fue resuelto.");
        await interaction.editReply("✅ Ticket cerrado. Gracias por confirmar la solución.");
      } else if (interaction.isButton() && interaction.customId === "vexen_ticket_staff_close") {
        const database = getDatabasePool();
        const schema = schemaIdentifier();
        const result = await database.query<any>(`SELECT * FROM ${schema}.tickets WHERE guild_id=$1 AND channel_id=$2 AND status='open' LIMIT 1`, [interaction.guildId, interaction.channelId]);
        const ticket = result.rows[0];
        if (!ticket || !(interaction.member instanceof GuildMember) || !canManageTicket(interaction.member, String(ticket.staff_role_id))) {
          await interaction.reply({ content: "❌ No puedes cerrar este ticket.", ephemeral: true });
          return;
        }
        const menu = new StringSelectMenuBuilder()
          .setCustomId("vexen_ticket_close_outcome")
          .setPlaceholder("Selecciona el resultado")
          .addOptions([
            { label: "Problema solucionado", value: "resolved", emoji: "✅" },
            { label: "Problema no resuelto", value: "unresolved", emoji: "⚠️" },
            { label: "Cierre administrativo", value: "administrative", emoji: "🔒" }
          ]);
        await interaction.reply({ content: "Selecciona el resultado del ticket:", components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)], ephemeral: true });
      } else if (interaction.isStringSelectMenu() && interaction.customId === "vexen_ticket_close_outcome") {
        const database = getDatabasePool();
        const schema = schemaIdentifier();
        const result = await database.query<any>(`SELECT * FROM ${schema}.tickets WHERE guild_id=$1 AND channel_id=$2 AND status='open' LIMIT 1`, [interaction.guildId, interaction.channelId]);
        const ticket = result.rows[0];
        if (!ticket || !(interaction.member instanceof GuildMember) || !canManageTicket(interaction.member, String(ticket.staff_role_id))) {
          await interaction.reply({ content: "❌ No puedes cerrar este ticket.", ephemeral: true });
          return;
        }
        await interaction.deferReply({ ephemeral: true });
        await closeTicket(interaction.guild, String(ticket.ticket_id), interaction.user.id, String(interaction.values[0] ?? "resolved"), "Cerrado desde Discord por el Staff.");
        await interaction.editReply("✅ Ticket cerrado.");
      }
    } catch (error) {
      console.error("[VEXEN TICKETS] Interacción falló:", error);
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({ content: "❌ No se pudo completar la acción del ticket.", ephemeral: true }).catch(() => undefined);
      } else if (interaction.deferred) {
        await interaction.editReply("❌ No se pudo completar la acción del ticket.").catch(() => undefined);
      }
    }
  };

  const onMessage = (message: Message) => {
    if (options.mainGuildId && message.guildId !== options.mainGuildId) return;
    void recordDiscordMessage(message).catch((error) => console.error("[VEXEN TICKETS] No se pudo registrar mensaje:", error));
  };

  client.on(Events.InteractionCreate, onInteraction);
  // /ticket se registra de forma autoritativa desde commandSurface.ts.
  client.on(Events.MessageCreate, onMessage);

  if (options.mainGuildId) {
    void backfillOpenTicketMessages(client, options.mainGuildId).catch((error) => {
      console.error("[VEXEN TICKETS] No se pudo importar el historial de tickets abiertos:", error);
    });
  }

  const database = getDatabasePool();
  const schema = schemaIdentifier();
  let running = false;
  const tick = async () => {
    if (running || !client.isReady() || !options.mainGuildId) return;
    running = true;
    try {
      const result = await database.query<TicketActionRow>(
        `
          SELECT id::TEXT,guild_id::TEXT,actor_id::TEXT,action_type,ticket_id::TEXT,payload
          FROM ${schema}.actions
          WHERE guild_id=$1 AND status='pending'
          ORDER BY created_at ASC
          LIMIT 10
        `,
        [options.mainGuildId]
      );
      for (const action of result.rows) {
        const claimed = await database.query(`UPDATE ${schema}.actions SET status='processing',started_at=NOW(),updated_at=NOW() WHERE id=$1 AND status='pending'`, [action.id]);
        if ((claimed.rowCount ?? 0) === 0) continue;
        try {
          const actionResult = await processAction(client, action);
          await database.query(`UPDATE ${schema}.actions SET status='completed',result=$2::jsonb,completed_at=NOW(),updated_at=NOW() WHERE id=$1`, [action.id, JSON.stringify(actionResult)]);
          await emitTicketEvent(action.guild_id, action.ticket_id, "action_completed", { actionId: action.id, actionType: action.action_type });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          await database.query(`UPDATE ${schema}.actions SET status='failed',error_message=$2,completed_at=NOW(),updated_at=NOW() WHERE id=$1`, [action.id, message.slice(0, 2000)]);
          await emitTicketEvent(action.guild_id, action.ticket_id, "action_failed", { actionId: action.id, actionType: action.action_type, message });
        }
      }
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), Math.max(1000, options.intervalMs ?? 1800));
  void tick();

  return () => {
    clearInterval(timer);
    client.off(Events.InteractionCreate, onInteraction);
    client.off(Events.MessageCreate, onMessage);
  };
}
