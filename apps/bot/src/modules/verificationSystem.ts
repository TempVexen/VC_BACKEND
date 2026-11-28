import { dispatchPostVerificationWelcome } from "./welcomeSystem.js";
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
  type ChatInputCommandInteraction
} from "discord.js";

import {
  addAuditLog,
  addControlEvent,
  getDatabasePool,
  getVerificationDatabaseSchema
} from "@vexmod/database";

type VerificationOptions = {
  mainGuildId: string | null;
  intervalMs?: number;
};

type VerificationActionRow = {
  id: string;
  guild_id: string;
  actor_id: string;
  action_type: "publish_panel" | "verify_user" | "apply_direct_access";
  payload: Record<string, any>;
};

function schemaIdentifier(): string {
  const schema = getVerificationDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

function isOwnerStaff(member: GuildMember): boolean {
  return member.id === member.guild.ownerId || member.roles.cache.some(
    (role) => role.name.trim().toUpperCase() === "OWNER"
  );
}

type VerificationPanelConfig = {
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
  if (value === "primary") return ButtonStyle.Primary;
  if (value === "secondary") return ButtonStyle.Secondary;
  if (value === "danger") return ButtonStyle.Danger;
  return ButtonStyle.Success;
}

function verificationPanelEmbed(config: VerificationPanelConfig = {}): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setTitle(config.embed_title || "VEXEN • CENTRO DE VERIFICACIÓN")
    .setDescription(config.embed_description || "Completa tu acceso a VEXEN pulsando el botón **Verificar**.")
    .setColor(Number(config.embed_color ?? 0x5865f2));
  if (config.author_text) embed.setAuthor({ name: String(config.author_text).slice(0, 256) });
  if (config.footer_text) embed.setFooter({ text: String(config.footer_text).slice(0, 2048) });
  if (config.thumbnail_url) embed.setThumbnail(String(config.thumbnail_url));
  if (config.image_url) embed.setImage(String(config.image_url));
  return embed;
}

function verificationPanelComponents(config: VerificationPanelConfig = {}) {
  const button = new ButtonBuilder()
    .setCustomId("vexen_verification_start")
    .setLabel(String(config.button_label || "Verificar").slice(0, 80))
    .setStyle(resolveButtonStyle(config.button_style));
  if (config.button_emoji) button.setEmoji(String(config.button_emoji));
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(button)];
}

async function emitVerificationEvent(
  guildId: string,
  userId: string | null,
  eventType: string,
  payload: Record<string, unknown> = {}
) {
  await addControlEvent({
    guildId,
    topic: "verification",
    entityId: userId,
    eventType,
    payload
  });
}

async function writeVerificationLog(
  guild: Guild,
  member: GuildMember,
  status: "success" | "failed",
  chosenRoleIds: string[],
  assignedRoleIds: string[],
  failedRoleIds: string[],
  reason: string
): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const settings = await database.query<any>(
    `SELECT verification_log_channel_id FROM ${schema}.settings WHERE guild_id=$1 LIMIT 1`,
    [guild.id]
  );
  const channelId = settings.rows[0]?.verification_log_channel_id
    ? String(settings.rows[0].verification_log_channel_id)
    : null;
  if (!channelId) return;
  const channel: any = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.()) return;
  const embed = new EmbedBuilder()
    .setTitle(status === "success" ? "✅ VERIFICACIÓN COMPLETADA" : "❌ VERIFICACIÓN FALLIDA")
    .setColor(status === "success" ? 0x57f287 : 0xed4245)
    .addFields(
      { name: "Usuario", value: `${member}\n${member.displayName}`, inline: false },
      { name: "ID", value: member.id, inline: false },
      { name: "Roles escogidos", value: chosenRoleIds.map((id) => `<@&${id}>`).join("\n") || "Ninguno", inline: false },
      { name: "Roles asignados", value: assignedRoleIds.map((id) => `<@&${id}>`).join("\n") || "Ninguno", inline: false }
    )
    .setFooter({ text: "VEXEN • VERIFICACIÓN" })
    .setTimestamp();
  if (failedRoleIds.length > 0) {
    embed.addFields({ name: "Roles pendientes o fallidos", value: failedRoleIds.map((id) => `<@&${id}>`).join("\n"), inline: false });
  }
  if (reason) embed.addFields({ name: "Resultado", value: reason.slice(0, 1024), inline: false });
  await channel.send({ embeds: [embed] }).catch(() => undefined);
}

async function saveVerificationEvent(input: {
  guild: Guild;
  member: GuildMember;
  status: "success" | "failed";
  source: "discord" | "control" | "direct_access";
  actorId?: string | null;
  forced?: boolean;
  chosenRoleIds?: string[];
  assignedRoleIds?: string[];
  failedRoleIds?: string[];
  reason?: string;
}): Promise<string> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const chosen = input.chosenRoleIds ?? [];
  const assigned = input.assignedRoleIds ?? [];
  const failed = input.failedRoleIds ?? [];
  const result = await database.query<{ id: string }>(
    `
      INSERT INTO ${schema}.events (
        guild_id,user_id,username,display_name,avatar_url,status,source,actor_id,
        chosen_role_ids,assigned_role_ids,failed_role_ids,reason,forced
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::BIGINT[],$10::BIGINT[],$11::BIGINT[],$12,$13)
      RETURNING id::TEXT
    `,
    [
      input.guild.id,
      input.member.id,
      input.member.user.username,
      input.member.displayName,
      input.member.displayAvatarURL({ size: 256 }),
      input.status,
      input.source,
      input.actorId ?? null,
      chosen,
      assigned,
      failed,
      input.reason ?? null,
      Boolean(input.forced)
    ]
  );
  await writeVerificationLog(
    input.guild,
    input.member,
    input.status,
    chosen,
    assigned,
    failed,
    input.reason ?? ""
  );
  await emitVerificationEvent(input.guild.id, input.member.id, "verification_completed", {
    verificationEventId: result.rows[0]?.id,
    status: input.status,
    source: input.source,
    actorId: input.actorId ?? null,
    reason: input.reason ?? null,
    forced: Boolean(input.forced)
  });
  return result.rows[0]?.id ?? "0";
}

async function executeVerification(
  guild: Guild,
  userId: string,
  source: "discord" | "control" | "direct_access",
  actorId?: string | null,
  options: { forced?: boolean; onboardingRoleId?: string | null } = {}
): Promise<{ success: boolean; reason: string; assignedRoleIds: string[] }> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const member = await guild.members.fetch(userId);
  const currentIds = new Set(member.roles.cache.keys());

  const transfers = await database.query<any>(
    `SELECT * FROM ${schema}.role_transfers WHERE guild_id=$1 ORDER BY created_at ASC`,
    [guild.id]
  );
  const forced = Boolean(options.forced);
  const forcedOnboardingRoleId = options.onboardingRoleId ? String(options.onboardingRoleId) : null;
  let matched = transfers.rows.filter((row: any) => currentIds.has(String(row.onboarding_role_id)));

  if (forced) {
    if (!forcedOnboardingRoleId) {
      const reason = "Para forzar la verificación debes indicar qué transferencia de incorporación se aplicará.";
      await saveVerificationEvent({ guild, member, status: "failed", source, actorId, forced, reason });
      return { success: false, reason, assignedRoleIds: [] };
    }
    const forcedTransfer = transfers.rows.find(
      (row: any) => String(row.onboarding_role_id) === forcedOnboardingRoleId
    );
    if (!forcedTransfer) {
      const reason = "La transferencia seleccionada no existe en la configuración de verificación.";
      await saveVerificationEvent({
        guild, member, status: "failed", source, actorId, forced,
        chosenRoleIds: [forcedOnboardingRoleId], reason
      });
      return { success: false, reason, assignedRoleIds: [] };
    }
    matched = [forcedTransfer];
  }

  if (matched.length === 0) {
    const reason = "No se encontró una transferencia de incorporación configurada para los roles actuales del usuario.";
    await saveVerificationEvent({ guild, member, status: "failed", source, actorId, forced, reason });
    return { success: false, reason, assignedRoleIds: [] };
  }

  const onboardingRoleIds = matched.map((row: any) => String(row.onboarding_role_id));
  const verifiedRoleIds = matched.map((row: any) => String(row.verified_role_id));
  const extras = await database.query<any>(
    `SELECT extra_role_id::TEXT FROM ${schema}.role_transfer_extras WHERE guild_id=$1 AND onboarding_role_id = ANY($2::BIGINT[])`,
    [guild.id, onboardingRoleIds]
  );
  const additional = await database.query<any>(
    `SELECT role_id::TEXT FROM ${schema}.additional_roles WHERE guild_id=$1`,
    [guild.id]
  );
  const addIds = [...new Set([
    ...verifiedRoleIds,
    ...extras.rows.map((row: any) => String(row.extra_role_id)),
    ...additional.rows.map((row: any) => String(row.role_id))
  ])];

  const botMember = guild.members.me;
  const missing: string[] = [];
  const unmanageable: string[] = [];
  for (const roleId of addIds) {
    const role = guild.roles.cache.get(roleId) ?? await guild.roles.fetch(roleId).catch(() => null);
    if (!role) {
      missing.push(roleId);
      continue;
    }
    if (!botMember || role.position >= botMember.roles.highest.position || role.managed) {
      unmanageable.push(roleId);
    }
  }
  for (const roleId of onboardingRoleIds) {
    const role = guild.roles.cache.get(roleId) ?? await guild.roles.fetch(roleId).catch(() => null);
    if (!role) {
      missing.push(roleId);
      continue;
    }
    if (currentIds.has(roleId) && (!botMember || role.position >= botMember.roles.highest.position || role.managed)) {
      unmanageable.push(roleId);
    }
  }
  const failedIds = [...new Set([...missing, ...unmanageable])];
  if (failedIds.length > 0) {
    const reason = missing.length > 0
      ? "Uno o más roles configurados ya no existen."
      : "VEXEN no tiene jerarquía suficiente para administrar uno o más roles configurados.";
    await saveVerificationEvent({
      guild,
      member,
      status: "failed",
      source,
      actorId,
      forced,
      chosenRoleIds: onboardingRoleIds,
      failedRoleIds: failedIds,
      reason
    });
    return { success: false, reason, assignedRoleIds: [] };
  }

  try {
    const newRoleIds = addIds.filter((roleId) => !currentIds.has(roleId));
    if (newRoleIds.length > 0) {
      await member.roles.add(newRoleIds, "VEXEN Control · verificación completada");
    }
    const removeRoleIds = onboardingRoleIds.filter((roleId) => currentIds.has(roleId));
    if (removeRoleIds.length > 0) {
      await member.roles.remove(removeRoleIds, "VEXEN Control · transferencia de incorporación");
    }
    const assignedRoleIds = newRoleIds;
    const reason = forced
      ? "Verificación forzada completada correctamente."
      : "Verificación completada correctamente.";
    await saveVerificationEvent({
      guild,
      member,
      status: "success",
      source,
      actorId,
      forced,
      chosenRoleIds: onboardingRoleIds,
      assignedRoleIds,
      reason
    });
    await addAuditLog({
      guildId: guild.id,
      actorId: actorId ?? userId,
      action: forced ? "verification_forced" : "verification_completed",
      targetType: "member",
      targetId: userId,
      metadata: { source, forced, onboardingRoleIds, assignedRoleIds }
    });
    void dispatchPostVerificationWelcome(member, [...new Set([...verifiedRoleIds, ...assignedRoleIds])]).catch((error) => {
      console.warn("[VEXEN WELCOME] No se pudo ejecutar la bienvenida post-verificación:", error);
    });
    return { success: true, reason, assignedRoleIds };
  } catch (error) {
    const reason = error instanceof Error
      ? `Discord rechazó la asignación de roles: ${error.message}`
      : "Discord rechazó la asignación de roles.";
    await saveVerificationEvent({
      guild,
      member,
      status: "failed",
      source,
      actorId,
      forced,
      chosenRoleIds: onboardingRoleIds,
      failedRoleIds: addIds,
      reason
    });
    return { success: false, reason, assignedRoleIds: [] };
  }
}


async function applyDirectAccess(
  guild: Guild,
  userId: string,
  actorId: string | null = null
): Promise<{ success: boolean; reason: string; assignedRoleIds: string[] }> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const config = await database.query<any>(
    `SELECT * FROM ${schema}.direct_access WHERE guild_id=$1 AND user_id=$2 AND enabled=TRUE LIMIT 1`,
    [guild.id,userId]
  );
  const row = config.rows[0];
  if (!row) return { success: false, reason: "El usuario no tiene Acceso directo configurado.", assignedRoleIds: [] };
  const member = await guild.members.fetch(userId);
  const roleResult = await database.query<{ role_id: string }>(
    `SELECT role_id::TEXT FROM ${schema}.direct_access_roles WHERE guild_id=$1 AND user_id=$2 ORDER BY created_at ASC`,
    [guild.id,userId]
  );
  const roleIds = roleResult.rows.map((item) => String(item.role_id));
  const currentIds = new Set(member.roles.cache.keys());
  const botMember = guild.members.me;
  const missing: string[] = [];
  const unmanageable: string[] = [];
  for (const roleId of roleIds) {
    const role = guild.roles.cache.get(roleId) ?? await guild.roles.fetch(roleId).catch(() => null);
    if (!role) { missing.push(roleId); continue; }
    if (role.managed || !botMember || role.position >= botMember.roles.highest.position) unmanageable.push(roleId);
  }
  if (missing.length || unmanageable.length) {
    const reason = missing.length ? "Uno o más roles de Acceso directo ya no existen." : "VEXEN no tiene jerarquía suficiente para aplicar Acceso directo.";
    await saveVerificationEvent({ guild,member,status:"failed",source:"direct_access",actorId,failedRoleIds:[...new Set([...missing,...unmanageable])],reason });
    return { success:false,reason,assignedRoleIds:[] };
  }
  const assignedRoleIds = roleIds.filter((id) => !currentIds.has(id));
  if (assignedRoleIds.length) await member.roles.add(assignedRoleIds,"VEXEN · Acceso directo");
  if (Boolean(row.remove_onboarding_roles)) {
    const onboarding = await database.query<{ onboarding_role_id: string }>(`SELECT onboarding_role_id::TEXT FROM ${schema}.role_transfers WHERE guild_id=$1`,[guild.id]);
    const removeIds = onboarding.rows.map((item) => String(item.onboarding_role_id)).filter((id) => member.roles.cache.has(id));
    if (removeIds.length) await member.roles.remove(removeIds,"VEXEN · Acceso directo sin verificación");
  }
  const reason = "Acceso directo aplicado correctamente; no requiere verificación manual.";
  await saveVerificationEvent({ guild,member,status:"success",source:"direct_access",actorId,assignedRoleIds,reason });
  await addAuditLog({ guildId:guild.id,actorId:actorId ?? userId,action:"verification_direct_access_applied",targetType:"member",targetId:userId,metadata:{assignedRoleIds} });
  void dispatchPostVerificationWelcome(member, assignedRoleIds).catch((error) => {
    console.warn("[VEXEN WELCOME] No se pudo ejecutar la bienvenida de Acceso directo:", error);
  });
  return { success:true,reason,assignedRoleIds };
}

async function publishVerificationPanel(
  client: Client,
  action: VerificationActionRow
): Promise<Record<string, unknown>> {
  const guild = client.guilds.cache.get(action.guild_id) ?? await client.guilds.fetch(action.guild_id);
  const actor = await guild.members.fetch(action.actor_id);
  if (!isOwnerStaff(actor)) throw new Error("Solo OWNER puede publicar el panel de verificación.");
  const channelId = String(action.payload.channelId ?? "");
  const channel: any = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId);
  if (!channel?.isTextBased?.() || channel.type === ChannelType.GuildCategory) {
    throw new Error("El canal seleccionado no admite mensajes.");
  }
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const existing = await database.query<any>(
    `SELECT panel_channel_id,panel_message_id FROM ${schema}.settings WHERE guild_id=$1 LIMIT 1`,
    [guild.id]
  );
  const panelResult = await database.query<VerificationPanelConfig>(
    `SELECT * FROM ${schema}.panel_config WHERE guild_id=$1 LIMIT 1`,
    [guild.id]
  );
  const panelConfig = panelResult.rows[0] ?? {};
  const panelPayload = {
    content: panelConfig.pre_message ? String(panelConfig.pre_message) : undefined,
    embeds: [verificationPanelEmbed(panelConfig)],
    components: verificationPanelComponents(panelConfig)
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
      INSERT INTO ${schema}.settings (
        guild_id,panel_channel_id,panel_message_id,configured_by,updated_at
      ) VALUES ($1,$2,$3,$4,NOW())
      ON CONFLICT (guild_id) DO UPDATE SET
        panel_channel_id=EXCLUDED.panel_channel_id,
        panel_message_id=EXCLUDED.panel_message_id,
        configured_by=EXCLUDED.configured_by,
        updated_at=NOW()
    `,
    [guild.id, channel.id, message.id, actor.id]
  );
  await emitVerificationEvent(guild.id, null, "panel_published", { channelId: channel.id, messageId: message.id });
  return { channelId: channel.id, messageId: message.id };
}

async function processAction(client: Client, action: VerificationActionRow): Promise<Record<string, unknown>> {
  if (action.action_type === "publish_panel") return publishVerificationPanel(client, action);
  if (action.action_type === "verify_user") {
    const guild = client.guilds.cache.get(action.guild_id) ?? await client.guilds.fetch(action.guild_id);
    const actor = await guild.members.fetch(action.actor_id);
    if (!isOwnerStaff(actor)) throw new Error("Solo OWNER puede ejecutar una verificación manual.");
    const userId = String(action.payload.userId ?? "");
    const forced = Boolean(action.payload.forced);
    const onboardingRoleId = action.payload.onboardingRoleId
      ? String(action.payload.onboardingRoleId)
      : null;
    const result = await executeVerification(
      guild, userId, "control", actor.id, { forced, onboardingRoleId }
    );
    if (!result.success) throw new Error(result.reason);
    return result;
  }
  if (action.action_type === "apply_direct_access") {
    const guild = client.guilds.cache.get(action.guild_id) ?? await client.guilds.fetch(action.guild_id);
    const actor = await guild.members.fetch(action.actor_id);
    if (!isOwnerStaff(actor)) throw new Error("Solo OWNER puede aplicar Acceso directo manualmente.");
    const result = await applyDirectAccess(guild,String(action.payload.userId ?? ""),actor.id);
    if (!result.success) throw new Error(result.reason);
    return result;
  }
  throw new Error("Acción de verificación no compatible.");
}


async function handleVerificationList(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.inCachedGuild()) return;
  if (!isOwnerStaff(interaction.member)) {
    await interaction.reply({ content:"❌ Solo OWNER puede consultar esta configuración.",ephemeral:true });
    return;
  }
  const database=getDatabasePool(); const schema=schemaIdentifier();
  const [transfers,additional] = await Promise.all([
    database.query<any>(`SELECT onboarding_role_id::TEXT,verified_role_id::TEXT FROM ${schema}.role_transfers WHERE guild_id=$1 ORDER BY created_at ASC`,[interaction.guildId]),
    database.query<any>(`SELECT role_id::TEXT FROM ${schema}.additional_roles WHERE guild_id=$1 ORDER BY created_at ASC`,[interaction.guildId])
  ]);
  const lines=transfers.rows.map((row:any)=>`• <@&${row.onboarding_role_id}> → <@&${row.verified_role_id}>`);
  const globals=additional.rows.map((row:any)=>`<@&${row.role_id}>`).join(", ") || "Ninguno";
  await interaction.reply({ content:`**Transferencias:**\n${lines.join("\n") || "Ninguna"}\n\n**Roles adicionales:** ${globals}`,ephemeral:true });
}

async function handleVerificationCommand(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.inCachedGuild()) return;
  if (!isOwnerStaff(interaction.member)) {
    await interaction.reply({
      content: "❌ Solo OWNER puede ejecutar una verificación manual o forzada.",
      ephemeral: true
    });
    return;
  }

  const target = interaction.options.getMember("usuario");
  const transferRole = interaction.options.getRole("transferencia");
  if (!(target instanceof GuildMember)) {
    await interaction.reply({ content: "❌ No se pudo resolver el miembro seleccionado.", ephemeral: true });
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  try {
    const forced = Boolean(transferRole);
    const result = await executeVerification(
      interaction.guild,
      target.id,
      "discord",
      interaction.user.id,
      { forced, onboardingRoleId: transferRole?.id ?? null }
    );
    if (!result.success) {
      await interaction.editReply(`❌ No se pudo completar la verificación. ${result.reason}`);
      return;
    }
    await interaction.editReply(
      forced
        ? `✅ Verificación forzada completada para ${target}.`
        : `✅ Verificación completada para ${target}.`
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error interno de verificación.";
    await interaction.editReply(`❌ ${message}`).catch(() => undefined);
  }
}

export function startVerificationSystem(client: Client, options: VerificationOptions): () => void {
  const onInteraction = async (interaction: any) => {
    if (!interaction.inGuild() || (options.mainGuildId && interaction.guildId !== options.mainGuildId)) return;
    if (interaction.isChatInputCommand?.() && interaction.commandName === "verificar") {
      await handleVerificationCommand(interaction);
      return;
    }
    if (interaction.isChatInputCommand?.() && interaction.commandName === "verificacion") {
      await handleVerificationList(interaction);
      return;
    }
    if (!interaction.isButton() || interaction.customId !== "vexen_verification_start") return;
    await interaction.deferReply({ ephemeral: true });
    try {
      const result = await executeVerification(interaction.guild, interaction.user.id, "discord", interaction.user.id);
      if (result.success) {
        await interaction.editReply("✅ Verificación completada. Tus roles fueron actualizados correctamente.");
      } else {
        await interaction.editReply(`❌ No se pudo completar la verificación. ${result.reason}`);
      }
    } catch (error) {
      console.error("[VEXEN VERIFICATION] Error:", error);
      await interaction.editReply("❌ La verificación no está disponible en este momento.").catch(() => undefined);
    }
  };
  client.on(Events.InteractionCreate, onInteraction);

  const onMemberAdd = (member: GuildMember) => {
    if (options.mainGuildId && member.guild.id !== options.mainGuildId) return;
    setTimeout(() => {
      void applyDirectAccess(member.guild, member.id).catch((error) => {
        console.warn("[VEXEN VERIFICATION] Acceso directo no aplicado:", error instanceof Error ? error.message : error);
      });
    }, 3500);
  };
  client.on(Events.GuildMemberAdd, onMemberAdd);

  // /verificar y /verificacion se registran desde commandSurface.ts.

  const database = getDatabasePool();
  const schema = schemaIdentifier();
  let running = false;
  const tick = async () => {
    if (running || !client.isReady() || !options.mainGuildId) return;
    running = true;
    try {
      const result = await database.query<VerificationActionRow>(
        `
          SELECT id::TEXT,guild_id::TEXT,actor_id::TEXT,action_type,payload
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
          await emitVerificationEvent(action.guild_id, String(action.payload.userId ?? "") || null, "action_completed", { actionId: action.id, actionType: action.action_type });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          await database.query(`UPDATE ${schema}.actions SET status='failed',error_message=$2,completed_at=NOW(),updated_at=NOW() WHERE id=$1`, [action.id, message.slice(0, 2000)]);
          await emitVerificationEvent(action.guild_id, String(action.payload.userId ?? "") || null, "action_failed", { actionId: action.id, actionType: action.action_type, message });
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
    client.off(Events.GuildMemberAdd, onMemberAdd);
  };
}
