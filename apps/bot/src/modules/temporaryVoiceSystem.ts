import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  Events,
  GuildMember,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  type Guild,
  type VoiceState
} from "discord.js";

import {
  addAuditLog,
  addControlEvent,
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

import { buildMessagePayload, renderTemplate, type StoredMessage } from "./messagePayload.js";

type OwnerPermissions = {
  rename: boolean;
  limit: boolean;
  privacy: boolean;
  allow: boolean;
  block: boolean;
  invite: boolean;
  kick: boolean;
  transfer: boolean;
  region: boolean;
  delete: boolean;
};

export type VoiceSettings = {
  enabled: boolean;
  creatorChannelId: string | null;
  creatorChannelName: string;
  panelChannelId: string | null;
  panelChannelName: string;
  categoryId: string | null;
  defaultChannelName: string;
  defaultUserLimit: number;
  maxUserLimit: number;
  defaultPrivate: boolean;
  emptyDeleteDelaySeconds: number;
  maxChannelsGlobal: number;
  maxChannelsPerUser: number;
  defaultCreationCooldownSeconds: number;
  ownerPermissions: OwnerPermissions;
  panelMessage: Record<string, unknown>;
  panelMessageId: string | null;
  ownerInfoDmEnabled: boolean;
  ownerInfoMessage: Record<string, unknown>;
};

type RoleRule = {
  roleId: string;
  priority: number;
  canCreate: boolean;
  cooldownSeconds: number | null;
  maxUserLimit: number | null;
  maxChannelsPerUser: number | null;
};

type VoicePolicy = {
  canCreate: boolean;
  appliedRoleId: string | null;
  appliedRoleName: string | null;
  cooldownSeconds: number;
  maxUserLimit: number;
  maxChannelsPerUser: number;
  permissions: OwnerPermissions;
};

type ActiveVoice = {
  channelId: string;
  ownerUserId: string;
  userLimit: number;
  memberCount: number;
  private: boolean;
  createdAt: Date | string;
};

const deleteTimers = new Map<string, NodeJS.Timeout>();

const DEFAULT_OWNER_PERMISSIONS: OwnerPermissions = {
  rename: true,
  limit: true,
  privacy: true,
  allow: true,
  block: true,
  invite: true,
  kick: true,
  transfer: true,
  region: false,
  delete: true
};

const OWNER_PERMISSION_LABELS: Record<keyof OwnerPermissions, string> = {
  rename: "Cambiar nombre",
  limit: "Cambiar límite",
  privacy: "Cambiar privacidad",
  allow: "Permitir usuarios",
  block: "Bloquear usuarios",
  invite: "Invitar usuarios",
  kick: "Expulsar usuarios",
  transfer: "Transferir propiedad",
  region: "Cambiar región",
  delete: "Eliminar su canal"
};

function enabledOwnerPermissionLabels(permissions: OwnerPermissions): string[] {
  return (Object.keys(OWNER_PERMISSION_LABELS) as Array<keyof OwnerPermissions>)
    .filter((key) => permissions[key])
    .map((key) => OWNER_PERMISSION_LABELS[key]);
}

function schemaIdentifier(): string {
  return `"${getDatabaseSchema().replaceAll('"', '""')}"`;
}

function normalizeOwnerPermissions(value: unknown): OwnerPermissions {
  const raw = typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
  return {
    rename: raw.rename !== false,
    limit: raw.limit !== false,
    privacy: raw.privacy !== false,
    allow: raw.allow !== false,
    block: raw.block !== false,
    invite: raw.invite !== false,
    kick: raw.kick !== false,
    transfer: raw.transfer !== false,
    region: raw.region === true,
    delete: raw.delete !== false
  };
}

export async function loadVoiceSettings(guildId: string): Promise<VoiceSettings> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const result = await database.query<any>(
    `
      SELECT enabled, creator_channel_id::TEXT, creator_channel_name,
             panel_channel_id::TEXT, panel_channel_name, category_id::TEXT,
             default_channel_name, default_user_limit, max_user_limit,
             default_private, empty_delete_delay_seconds, max_channels_global,
             max_channels_per_user, default_creation_cooldown_seconds,
             owner_permissions, panel_message, panel_message_id::TEXT,
             owner_info_dm_enabled, owner_info_message
      FROM ${schema}.voice_settings
      WHERE guild_id=$1
    `,
    [guildId]
  );
  const row = result.rows[0];
  return {
    enabled: Boolean(row?.enabled),
    creatorChannelId: row?.creator_channel_id ? String(row.creator_channel_id) : null,
    creatorChannelName: String(row?.creator_channel_name ?? "➕・crear-vc"),
    panelChannelId: row?.panel_channel_id ? String(row.panel_channel_id) : null,
    panelChannelName: String(row?.panel_channel_name ?? "🎛️・panel-vc"),
    categoryId: row?.category_id ? String(row.category_id) : null,
    defaultChannelName: String(row?.default_channel_name ?? "🔊・{display_name}"),
    defaultUserLimit: Number(row?.default_user_limit ?? 0),
    maxUserLimit: Number(row?.max_user_limit ?? 10),
    defaultPrivate: Boolean(row?.default_private),
    emptyDeleteDelaySeconds: Number(row?.empty_delete_delay_seconds ?? 10),
    maxChannelsGlobal: Number(row?.max_channels_global ?? 50),
    maxChannelsPerUser: Number(row?.max_channels_per_user ?? 1),
    defaultCreationCooldownSeconds: Number(row?.default_creation_cooldown_seconds ?? 60),
    ownerPermissions: row ? normalizeOwnerPermissions(row.owner_permissions) : DEFAULT_OWNER_PERMISSIONS,
    panelMessage: row?.panel_message ?? {},
    panelMessageId: row?.panel_message_id ? String(row.panel_message_id) : null,
    ownerInfoDmEnabled: row?.owner_info_dm_enabled !== false,
    ownerInfoMessage: row?.owner_info_message ?? {}
  };
}

async function roleRules(guildId: string): Promise<RoleRule[]> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const result = await database.query<any>(
    `
      SELECT role_id::TEXT, priority, can_create, cooldown_seconds,
             max_user_limit, max_channels_per_user
      FROM ${schema}.voice_role_rules
      WHERE guild_id=$1
      ORDER BY priority DESC, role_id ASC
    `,
    [guildId]
  );
  return result.rows.map((row: any) => ({
    roleId: String(row.role_id),
    priority: Number(row.priority ?? 0),
    canCreate: Boolean(row.can_create),
    cooldownSeconds: row.cooldown_seconds === null ? null : Number(row.cooldown_seconds),
    maxUserLimit: row.max_user_limit === null ? null : Number(row.max_user_limit),
    maxChannelsPerUser: row.max_channels_per_user === null ? null : Number(row.max_channels_per_user)
  }));
}

export async function resolveVoicePolicy(member: GuildMember, settings?: VoiceSettings): Promise<VoicePolicy> {
  const config = settings ?? await loadVoiceSettings(member.guild.id);
  const rules = await roleRules(member.guild.id);
  const matched = rules.filter((rule) => member.roles.cache.has(rule.roleId));
  const rule = matched[0] ?? null;
  const canCreate = rules.length === 0 ? true : Boolean(rule?.canCreate);
  const appliedRole = rule ? member.guild.roles.cache.get(rule.roleId) : null;
  return {
    canCreate,
    appliedRoleId: rule?.roleId ?? null,
    appliedRoleName: appliedRole?.name ?? null,
    cooldownSeconds: rule?.cooldownSeconds ?? config.defaultCreationCooldownSeconds,
    maxUserLimit: rule?.maxUserLimit ?? config.maxUserLimit,
    maxChannelsPerUser: rule?.maxChannelsPerUser ?? config.maxChannelsPerUser,
    permissions: config.ownerPermissions
  };
}

function sanitizeChannelName(name: string): string {
  return name
    .replace(/@everyone/gi, "everyone")
    .replace(/@here/gi, "here")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100) || "Canal temporal";
}

function voiceVariables(member: GuildMember, policy: VoicePolicy, settings: VoiceSettings) {
  return {
    username: member.user.username,
    display_name: member.displayName,
    user_id: member.id,
    server: member.guild.name,
    members: member.guild.memberCount,
    cooldown: policy.cooldownSeconds,
    max_users: policy.maxUserLimit,
    max_channels: policy.maxChannelsPerUser,
    role: policy.appliedRoleName ?? "Configuración general",
    privacy: settings.defaultPrivate ? "Privado" : "Público"
  };
}

async function getActiveVoice(guildId: string, channelId: string): Promise<ActiveVoice | null> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const result = await database.query<any>(
    `SELECT channel_id::TEXT, owner_user_id::TEXT, user_limit, member_count, private, created_at FROM ${schema}.temporary_voice_channels WHERE guild_id=$1 AND channel_id=$2 LIMIT 1`,
    [guildId, channelId]
  );
  const row = result.rows[0];
  return row ? { channelId: String(row.channel_id), ownerUserId: String(row.owner_user_id), userLimit: Number(row.user_limit), memberCount: Number(row.member_count ?? 0), private: Boolean(row.private), createdAt: row.created_at } : null;
}

async function getOwnerChannels(guildId: string, ownerUserId: string): Promise<ActiveVoice[]> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const result = await database.query<any>(
    `SELECT channel_id::TEXT, owner_user_id::TEXT, user_limit, member_count, private, created_at FROM ${schema}.temporary_voice_channels WHERE guild_id=$1 AND owner_user_id=$2 ORDER BY created_at ASC`,
    [guildId, ownerUserId]
  );
  return result.rows.map((row: any) => ({ channelId: String(row.channel_id), ownerUserId: String(row.owner_user_id), userLimit: Number(row.user_limit), memberCount: Number(row.member_count ?? 0), private: Boolean(row.private), createdAt: row.created_at }));
}

async function emitVoice(guildId: string, entityId: string | null, eventType: string, payload: Record<string, unknown> = {}): Promise<void> {
  await addControlEvent({ guildId, topic: "voice", entityId, eventType, payload });
}

async function sendCreationInfo(member: GuildMember, channelId: string, policy: VoicePolicy, settings: VoiceSettings): Promise<void> {
  if (!settings.ownerInfoDmEnabled) return;
  const allowed = enabledOwnerPermissionLabels(policy.permissions).join(", ");
  const source = (settings.ownerInfoMessage ?? {}) as StoredMessage;
  const base = buildMessagePayload(source, {
    ...voiceVariables(member, policy, settings),
    channel: `<#${channelId}>`,
    allowed_actions: allowed || "Ninguna"
  });
  if (base.embeds?.[0]) {
    const fields = Array.isArray(base.embeds[0].fields) ? [...base.embeds[0].fields] : [];
    fields.push(
      { name: "Tu configuración", value: `Rol aplicado: **${policy.appliedRoleName ?? "General"}**\nCooldown: **${policy.cooldownSeconds}s**\nMáximo de canales: **${policy.maxChannelsPerUser}**\nMáximo de usuarios: **${policy.maxUserLimit === 0 ? "Sin límite" : policy.maxUserLimit}**`, inline: false },
      { name: "Acciones disponibles", value: allowed || "Ninguna", inline: false }
    );
    base.embeds[0].fields = fields.slice(0, 25);
  }
  await member.send(base);
}

async function handleCreate(member: GuildMember): Promise<void> {
  if (member.user.bot) return;
  const settings = await loadVoiceSettings(member.guild.id);
  if (!settings.enabled || !settings.creatorChannelId) return;
  const policy = await resolveVoicePolicy(member, settings);
  const existing = await getOwnerChannels(member.guild.id, member.id);
  if (existing.length > 0 && existing.length >= policy.maxChannelsPerUser) {
    const channel = member.guild.channels.cache.get(existing[0]!.channelId) ?? await member.guild.channels.fetch(existing[0]!.channelId).catch(() => null);
    if (channel?.isVoiceBased()) {
      await member.voice.setChannel(channel, "VEXEN Voz temporal · canal existente").catch(() => undefined);
      await member.send(`ℹ️ Ya tienes un canal temporal activo: <#${channel.id}>.`).catch(() => undefined);
      return;
    }
  }
  if (!policy.canCreate) {
    await member.voice.disconnect("VEXEN Voz temporal · rol sin permiso").catch(() => undefined);
    await member.send(`⛔ Tu configuración actual no permite crear canales temporales. Rol aplicado: **${policy.appliedRoleName ?? "ninguno"}**.`).catch(() => undefined);
    await emitVoice(member.guild.id, member.id, "voice_creation_denied", { reason: "role_not_allowed", roleId: policy.appliedRoleId });
    return;
  }

  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const globalCount = await database.query<{ count: number }>(`SELECT COUNT(*)::INTEGER AS count FROM ${schema}.temporary_voice_channels WHERE guild_id=$1`, [member.guild.id]);
  if ((globalCount.rows[0]?.count ?? 0) >= settings.maxChannelsGlobal) {
    await member.voice.disconnect("VEXEN Voz temporal · máximo global alcanzado").catch(() => undefined);
    await member.send("⚠️ El servidor alcanzó el máximo de canales temporales activos. Intenta de nuevo más tarde.").catch(() => undefined);
    return;
  }

  const cooldown = await database.query<{ last_created_at: Date | string }>(`SELECT last_created_at FROM ${schema}.voice_cooldowns WHERE guild_id=$1 AND user_id=$2`, [member.guild.id, member.id]);
  const last = cooldown.rows[0]?.last_created_at ? new Date(cooldown.rows[0].last_created_at).getTime() : 0;
  const remaining = Math.ceil((last + policy.cooldownSeconds * 1000 - Date.now()) / 1000);
  if (remaining > 0) {
    await member.voice.disconnect("VEXEN Voz temporal · cooldown activo").catch(() => undefined);
    await member.send(`⏱️ Debes esperar **${remaining}s** antes de crear otro canal temporal.`).catch(() => undefined);
    await emitVoice(member.guild.id, member.id, "voice_creation_denied", { reason: "cooldown", remainingSeconds: remaining });
    return;
  }

  const variables = voiceVariables(member, policy, settings);
  const channelName = sanitizeChannelName(renderTemplate(settings.defaultChannelName, variables));
  const effectiveLimit = settings.defaultUserLimit === 0 ? 0 : Math.min(settings.defaultUserLimit, policy.maxUserLimit || 99);
  const overwrites = settings.defaultPrivate ? [
    { id: member.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect] },
    { id: member.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect] }
  ] : [];

  const channel = await member.guild.channels.create({
    name: channelName,
    type: ChannelType.GuildVoice,
    parent: settings.categoryId ?? undefined,
    userLimit: effectiveLimit,
    permissionOverwrites: overwrites,
    reason: `VEXEN Voz temporal · propietario ${member.user.tag}`
  });

  await database.query(
    `INSERT INTO ${schema}.temporary_voice_channels (guild_id,channel_id,owner_user_id,user_limit,member_count,private,created_at,last_active_at,updated_at) VALUES ($1,$2,$3,$4,0,$5,NOW(),NOW(),NOW())`,
    [member.guild.id, channel.id, member.id, effectiveLimit, settings.defaultPrivate]
  );
  await database.query(
    `INSERT INTO ${schema}.voice_cooldowns (guild_id,user_id,last_created_at) VALUES ($1,$2,NOW()) ON CONFLICT (guild_id,user_id) DO UPDATE SET last_created_at=NOW()`,
    [member.guild.id, member.id]
  );
  await member.voice.setChannel(channel, "VEXEN Voz temporal · canal creado").catch(() => undefined);
  await updateActivePresence(member.guild, channel.id).catch(() => undefined);
  await addAuditLog({ guildId: member.guild.id, actorId: member.id, action: "temp_voice_created", targetType: "channel", targetId: channel.id, metadata: { ownerUserId: member.id, userLimit: effectiveLimit, private: settings.defaultPrivate, appliedRoleId: policy.appliedRoleId } });
  await emitVoice(member.guild.id, channel.id, "temp_voice_created", { ownerUserId: member.id, name: channel.name, userLimit: effectiveLimit, private: settings.defaultPrivate, memberCount: channel.members.size });
  await sendCreationInfo(member, channel.id, policy, settings).catch(async (error) => {
    await emitVoice(member.guild.id, channel.id, "voice_owner_dm_failed", { ownerUserId: member.id, message: error instanceof Error ? error.message : String(error) });
  });
}

async function deleteTemporaryVoice(guild: Guild, channelId: string, actorId: string | null = null, reason = "Canal temporal vacío"): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const active = await getActiveVoice(guild.id, channelId);
  if (!active) return;
  const channel = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
  if (channel?.isVoiceBased() && channel.members.size > 0 && !actorId) return;
  if (channel) await channel.delete(`VEXEN Voz temporal · ${reason}`).catch(() => undefined);
  await database.query(`DELETE FROM ${schema}.temporary_voice_permissions WHERE guild_id=$1 AND channel_id=$2`, [guild.id, channelId]);
  await database.query(`DELETE FROM ${schema}.temporary_voice_channels WHERE guild_id=$1 AND channel_id=$2`, [guild.id, channelId]);
  await addAuditLog({ guildId: guild.id, actorId: actorId ?? active.ownerUserId, action: "temp_voice_deleted", targetType: "channel", targetId: channelId, metadata: { ownerUserId: active.ownerUserId, reason } });
  await emitVoice(guild.id, channelId, "temp_voice_deleted", { ownerUserId: active.ownerUserId, reason });
}

async function transferOwner(guild: Guild, channelId: string, newOwnerId: string, actorId: string | null): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const active = await getActiveVoice(guild.id, channelId);
  if (!active) throw new Error("El canal temporal ya no está activo.");
  const newOwner = await guild.members.fetch(newOwnerId);
  const channel = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId);
  if (!channel?.isVoiceBased()) throw new Error("El canal de voz ya no existe.");
  await channel.permissionOverwrites.edit(newOwner.id, { ViewChannel: true, Connect: true });
  await database.query(`UPDATE ${schema}.temporary_voice_channels SET owner_user_id=$3,updated_at=NOW() WHERE guild_id=$1 AND channel_id=$2`, [guild.id, channelId, newOwner.id]);
  await addAuditLog({ guildId: guild.id, actorId: actorId ?? active.ownerUserId, action: "temp_voice_owner_transferred", targetType: "channel", targetId: channelId, metadata: { previousOwnerUserId: active.ownerUserId, ownerUserId: newOwner.id } });
  await emitVoice(guild.id, channelId, "temp_voice_owner_transferred", { previousOwnerUserId: active.ownerUserId, ownerUserId: newOwner.id });
}

async function scheduleEmptyDeletion(guild: Guild, channelId: string): Promise<void> {
  const active = await getActiveVoice(guild.id, channelId);
  if (!active) return;
  const settings = await loadVoiceSettings(guild.id);
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  await database.query(`UPDATE ${schema}.temporary_voice_channels SET member_count=0,updated_at=NOW() WHERE guild_id=$1 AND channel_id=$2`, [guild.id, channelId]);
  const existing = deleteTimers.get(channelId);
  if (existing) clearTimeout(existing);
  const delayMs = Math.max(0, settings.emptyDeleteDelaySeconds) * 1000;
  const timer = setTimeout(() => {
    deleteTimers.delete(channelId);
    void deleteTemporaryVoice(guild, channelId).catch((error) => console.error("[VEXEN VOICE] No se pudo eliminar VC vacío:", error));
  }, delayMs);
  deleteTimers.set(channelId, timer);
  await emitVoice(guild.id, channelId, "temp_voice_empty", { ownerUserId: active.ownerUserId, deleteAfterSeconds: settings.emptyDeleteDelaySeconds, memberCount: 0 });
}

async function maybeTransferDepartedOwner(oldState: VoiceState): Promise<void> {
  if (!oldState.channelId || !oldState.member) return;
  const active = await getActiveVoice(oldState.guild.id, oldState.channelId);
  if (!active || active.ownerUserId !== oldState.member.id) return;
  const channel = oldState.guild.channels.cache.get(oldState.channelId);
  if (!channel?.isVoiceBased() || channel.members.size === 0) return;
  const candidates = [...channel.members.values()]
    .filter((member) => !member.user.bot)
    .sort((a, b) => (a.joinedTimestamp ?? 0) - (b.joinedTimestamp ?? 0));
  const nextOwner = candidates[0];
  if (nextOwner) await transferOwner(oldState.guild, channel.id, nextOwner.id, null);
}

async function updateActivePresence(guild: Guild, channelId: string): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const active = await getActiveVoice(guild.id, channelId);
  if (!active) return;
  const channel = guild.channels.cache.get(channelId);
  const memberCount = channel?.isVoiceBased() ? channel.members.size : 0;
  await database.query(`UPDATE ${schema}.temporary_voice_channels SET member_count=$3,last_active_at=NOW(),updated_at=NOW() WHERE guild_id=$1 AND channel_id=$2`, [guild.id, channelId, memberCount]);
  await emitVoice(guild.id, channelId, "temp_voice_presence_updated", { ownerUserId: active.ownerUserId, memberCount });
}

async function findExistingBaseChannel(
  guild: Guild,
  type: ChannelType.GuildVoice | ChannelType.GuildText,
  configuredName: string,
  categoryId: string | null
): Promise<any | null> {
  const expectedName = sanitizeChannelName(configuredName);
  await guild.channels.fetch().catch(() => undefined);
  const candidates = [...guild.channels.cache.values()]
    .filter((channel: any) => channel.type === type && channel.name === expectedName)
    .filter((channel: any) => !categoryId || channel.parentId === categoryId)
    .sort((a: any, b: any) => {
      try { return BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0; }
      catch { return String(a.id).localeCompare(String(b.id)); }
    });
  return candidates[0] ?? null;
}

export async function syncVoiceInfrastructure(guild: Guild, actorId: string | null = null): Promise<Record<string, unknown>> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const settings = await loadVoiceSettings(guild.id);

  let creator = settings.creatorChannelId
    ? (guild.channels.cache.get(settings.creatorChannelId) ?? await guild.channels.fetch(settings.creatorChannelId).catch(() => null))
    : null;
  if (!creator || creator.type !== ChannelType.GuildVoice) {
    creator = await findExistingBaseChannel(guild, ChannelType.GuildVoice, settings.creatorChannelName, settings.categoryId);
  }
  if (!creator || creator.type !== ChannelType.GuildVoice) {
    creator = await guild.channels.create({
      name: sanitizeChannelName(settings.creatorChannelName),
      type: ChannelType.GuildVoice,
      parent: settings.categoryId ?? undefined,
      reason: "VEXEN Voz temporal · infraestructura"
    });
  } else if (creator.name !== sanitizeChannelName(settings.creatorChannelName)) {
    await creator.setName(sanitizeChannelName(settings.creatorChannelName), "VEXEN Voz temporal · configuración CONTROL");
  }

  let panel = settings.panelChannelId
    ? (guild.channels.cache.get(settings.panelChannelId) ?? await guild.channels.fetch(settings.panelChannelId).catch(() => null))
    : null;
  if (!panel || panel.type !== ChannelType.GuildText) {
    panel = await findExistingBaseChannel(guild, ChannelType.GuildText, settings.panelChannelName, settings.categoryId);
  }
  if (!panel || panel.type !== ChannelType.GuildText) {
    panel = await guild.channels.create({
      name: sanitizeChannelName(settings.panelChannelName),
      type: ChannelType.GuildText,
      parent: settings.categoryId ?? undefined,
      reason: "VEXEN Voz temporal · panel"
    });
  } else if (panel.name !== sanitizeChannelName(settings.panelChannelName)) {
    await panel.setName(sanitizeChannelName(settings.panelChannelName), "VEXEN Voz temporal · configuración CONTROL");
  }

  await database.query(
    `
      INSERT INTO ${schema}.voice_settings (
        guild_id, creator_channel_id, panel_channel_id, configured_by, updated_at
      ) VALUES ($1,$2,$3,$4,NOW())
      ON CONFLICT (guild_id) DO UPDATE SET
        creator_channel_id=EXCLUDED.creator_channel_id,
        panel_channel_id=EXCLUDED.panel_channel_id,
        updated_at=NOW()
    `,
    [guild.id, creator.id, panel.id, actorId]
  );
  await addAuditLog({ guildId: guild.id, actorId, action: "temp_voice_infrastructure_synced", targetType: "guild", targetId: guild.id, metadata: { creatorChannelId: creator.id, panelChannelId: panel.id } });
  await emitVoice(guild.id, guild.id, "voice_infrastructure_synced", { creatorChannelId: creator.id, panelChannelId: panel.id });
  return { creatorChannelId: creator.id, panelChannelId: panel.id };
}

function buttonStyle(value: unknown): ButtonStyle {
  if (value === "secondary") return ButtonStyle.Secondary;
  if (value === "success") return ButtonStyle.Success;
  if (value === "danger") return ButtonStyle.Danger;
  return ButtonStyle.Primary;
}

export async function publishVoicePanel(guild: Guild, actorId: string | null = null): Promise<Record<string, unknown>> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  await syncVoiceInfrastructure(guild, actorId);
  const settings = await loadVoiceSettings(guild.id);
  if (!settings.panelChannelId) throw new Error("No se pudo resolver el canal Panel VC.");
  const channel = guild.channels.cache.get(settings.panelChannelId) ?? await guild.channels.fetch(settings.panelChannelId);
  if (!channel?.isTextBased() || !("send" in channel) || !("messages" in channel)) throw new Error("El canal Panel VC no permite mensajes.");
  const panel = settings.panelMessage as any;
  const payload = buildMessagePayload({ type: panel.type === "text" ? "text" : "embed", content: panel.content, embed: panel.embed }, {});
  const capabilities = enabledOwnerPermissionLabels(settings.ownerPermissions);
  const capabilitiesText = capabilities.length > 0 ? capabilities.map((label) => `• ${label}`).join("\n") : "• Sin acciones habilitadas";
  if (payload.embeds?.[0]) {
    const fields = Array.isArray(payload.embeds[0].fields) ? [...payload.embeds[0].fields] : [];
    fields.push({ name: "Qué puedes administrar", value: capabilitiesText, inline: false });
    payload.embeds[0].fields = fields.slice(0, 25);
  } else {
    const current = typeof payload.content === "string" ? payload.content.trim() : "";
    payload.content = `${current}${current ? "\n\n" : ""}**Desde tu panel puedes:**\n${capabilitiesText}`;
  }
  const button = new ButtonBuilder()
    .setCustomId("vexen_vc_manage")
    .setLabel(String(panel.buttonLabel ?? "Administrar mi VC").slice(0, 80))
    .setStyle(buttonStyle(panel.buttonStyle));
  if (typeof panel.buttonEmoji === "string" && panel.buttonEmoji.trim()) button.setEmoji(panel.buttonEmoji.trim());
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(button);
  let message: any = settings.panelMessageId ? await channel.messages.fetch(settings.panelMessageId).catch(() => null) : null;
  if (message) await message.edit({ ...payload, components: [row] });
  else message = await channel.send({ ...payload, components: [row] });
  await database.query(`UPDATE ${schema}.voice_settings SET panel_message_id=$2,updated_at=NOW() WHERE guild_id=$1`, [guild.id, message.id]);
  await emitVoice(guild.id, message.id, "voice_panel_published", { channelId: channel.id, messageId: message.id });
  return { channelId: channel.id, messageId: message.id };
}

function actionButton(customId: string, label: string, style: ButtonStyle = ButtonStyle.Secondary): ButtonBuilder {
  return new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style);
}

async function ownerContext(interaction: any): Promise<{ member: GuildMember; active: ActiveVoice; policy: VoicePolicy; settings: VoiceSettings; channel: any } | null> {
  if (!interaction.inCachedGuild?.()) return null;
  const member = interaction.member instanceof GuildMember ? interaction.member : await interaction.guild.members.fetch(interaction.user.id);
  const active = (await getOwnerChannels(interaction.guildId, interaction.user.id))[0] ?? null;
  if (!active) return null;
  const channel = interaction.guild.channels.cache.get(active.channelId) ?? await interaction.guild.channels.fetch(active.channelId).catch(() => null);
  if (!channel?.isVoiceBased()) return null;
  const settings = await loadVoiceSettings(interaction.guildId);
  const policy = await resolveVoicePolicy(member, settings);
  return { member, active, policy, settings, channel };
}

async function showOwnerPanel(interaction: any): Promise<void> {
  const context = await ownerContext(interaction);
  if (!context) {
    await interaction.reply({ content: "ℹ️ No tienes un canal temporal activo bajo tu propiedad.", ephemeral: true });
    return;
  }
  const { active, policy, channel } = context;
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  const buttons: ButtonBuilder[] = [];
  if (policy.permissions.rename) buttons.push(actionButton(`vexen_vc:rename:${active.channelId}`, "✏️ Nombre"));
  if (policy.permissions.limit) buttons.push(actionButton(`vexen_vc:limit:${active.channelId}`, "👥 Límite"));
  if (policy.permissions.privacy) buttons.push(actionButton(`vexen_vc:privacy:${active.channelId}`, active.private ? "🔓 Público" : "🔒 Privado"));
  if (policy.permissions.allow) buttons.push(actionButton(`vexen_vc:allow:${active.channelId}`, "✅ Permitir"));
  if (policy.permissions.block) buttons.push(actionButton(`vexen_vc:block:${active.channelId}`, "⛔ Bloquear"));
  if (policy.permissions.invite) buttons.push(actionButton(`vexen_vc:invite:${active.channelId}`, "📨 Invitar"));
  if (policy.permissions.kick) buttons.push(actionButton(`vexen_vc:kick:${active.channelId}`, "👢 Expulsar"));
  if (policy.permissions.transfer) buttons.push(actionButton(`vexen_vc:transfer:${active.channelId}`, "👑 Transferir"));
  if (policy.permissions.region) buttons.push(actionButton(`vexen_vc:region:${active.channelId}`, "🌍 Región"));
  buttons.push(actionButton(`vexen_vc:info:${active.channelId}`, "ℹ️ Mis permisos", ButtonStyle.Primary));
  if (policy.permissions.delete) buttons.push(actionButton(`vexen_vc:delete:${active.channelId}`, "🗑️ Eliminar", ButtonStyle.Danger));
  for (let i = 0; i < buttons.length; i += 5) rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons.slice(i, i + 5)));
  await interaction.reply({
    content: `🎛️ **Tu canal:** ${channel}\nPropietario: <@${interaction.user.id}> · Usuarios: **${channel.members.size}/${channel.userLimit || "∞"}**`,
    components: rows,
    ephemeral: true
  });
}

function userSelectRow(action: string, channelId: string): ActionRowBuilder<UserSelectMenuBuilder> {
  return new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
    new UserSelectMenuBuilder().setCustomId(`vexen_vc_user:${action}:${channelId}`).setPlaceholder("Seleccionar usuario").setMinValues(1).setMaxValues(1)
  );
}

async function handleOwnerButton(interaction: any): Promise<void> {
  const match = /^vexen_vc:(rename|limit|privacy|allow|block|invite|kick|transfer|region|info|delete):(\d{16,20})$/.exec(interaction.customId);
  if (!match) return;
  const action = match[1]!;
  const channelId = match[2]!;
  const context = await ownerContext(interaction);
  if (!context || context.active.channelId !== channelId) {
    await interaction.reply({ content: "⛔ Ya no eres propietario de este canal.", ephemeral: true });
    return;
  }
  const { active, policy, settings, channel, member } = context;
  if (action === "rename" || action === "limit") {
    const allowed = action === "rename" ? policy.permissions.rename : policy.permissions.limit;
    if (!allowed) { await interaction.reply({ content: "⛔ Esta acción no está habilitada para tu configuración.", ephemeral: true }); return; }
    const modal = new ModalBuilder().setCustomId(`vexen_vc_modal:${action}:${channelId}`).setTitle(action === "rename" ? "Cambiar nombre del canal" : "Cambiar límite de usuarios");
    const input = new TextInputBuilder()
      .setCustomId("value")
      .setLabel(action === "rename" ? "Nuevo nombre" : `Límite (0-${policy.maxUserLimit || 99}; 0 = sin límite)`)
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setValue(action === "rename" ? channel.name : String(channel.userLimit ?? 0));
    modal.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
    await interaction.showModal(modal);
    return;
  }
  if (action === "info") {
    const enabled = enabledOwnerPermissionLabels(policy.permissions).map((label) => `✓ ${label}`).join("\n") || "Ninguna";
    await interaction.reply({ content: `ℹ️ **TU CONFIGURACIÓN DE VOZ**\nRol aplicado: **${policy.appliedRoleName ?? "General"}**\nCooldown: **${policy.cooldownSeconds}s**\nMáximo de canales: **${policy.maxChannelsPerUser}**\nMáximo de usuarios: **${policy.maxUserLimit === 0 ? "Sin límite" : policy.maxUserLimit}**\nPrivacidad inicial: **${settings.defaultPrivate ? "Privada" : "Pública"}**\n\n${enabled}`, ephemeral: true });
    return;
  }
  if (action === "region") {
    if (!policy.permissions.region) { await interaction.reply({ content: "⛔ No tienes permiso para cambiar la región.", ephemeral: true }); return; }
    const regions = await interaction.guild.fetchVoiceRegions();
    const options = [
      { label: "Automática", value: "auto", description: "Discord selecciona la mejor región" },
      ...[...regions.values()]
        .filter((region: any) => !region.deprecated)
        .slice(0, 24)
        .map((region: any) => ({
          label: String(region.name ?? region.id).slice(0, 100),
          value: String(region.id).slice(0, 100),
          description: region.optimal ? "Recomendada por Discord" : undefined
        }))
    ];
    const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`vexen_vc_region:${channelId}`)
        .setPlaceholder("Seleccionar región de voz")
        .addOptions(options)
    );
    await interaction.reply({ content: "🌍 Selecciona la región para tu VC. Usa **Automática** para que Discord la gestione.", components: [row], ephemeral: true });
    return;
  }
  if (action === "privacy") {
    if (!policy.permissions.privacy) { await interaction.reply({ content: "⛔ No tienes permiso para cambiar la privacidad.", ephemeral: true }); return; }
    const nextPrivate = !active.private;
    await channel.permissionOverwrites.edit(member.guild.roles.everyone.id, { ViewChannel: nextPrivate ? false : null, Connect: nextPrivate ? false : null });
    await channel.permissionOverwrites.edit(member.id, { ViewChannel: true, Connect: true });
    const database = getDatabasePool(); const schema = schemaIdentifier();
    await database.query(`UPDATE ${schema}.temporary_voice_channels SET private=$3,updated_at=NOW() WHERE guild_id=$1 AND channel_id=$2`, [member.guild.id, channelId, nextPrivate]);
    await emitVoice(member.guild.id, channelId, "temp_voice_privacy_changed", { ownerUserId: member.id, private: nextPrivate });
    await interaction.reply({ content: nextPrivate ? "🔒 Tu canal ahora es privado." : "🔓 Tu canal ahora es público.", ephemeral: true });
    return;
  }
  if (["allow","block","invite","kick","transfer"].includes(action)) {
    const allowed = (policy.permissions as any)[action] === true;
    if (!allowed) { await interaction.reply({ content: "⛔ Esta acción no está habilitada para ti.", ephemeral: true }); return; }
    await interaction.reply({ content: `Selecciona el usuario para **${action}**:`, components: [userSelectRow(action, channelId)], ephemeral: true });
    return;
  }
  if (action === "delete") {
    if (!policy.permissions.delete) { await interaction.reply({ content: "⛔ No tienes permiso para eliminar el canal.", ephemeral: true }); return; }
    await interaction.reply({ content: "🗑️ Canal eliminado.", ephemeral: true });
    await deleteTemporaryVoice(member.guild, channelId, member.id, "Eliminado por el propietario");
  }
}

async function handleModal(interaction: any): Promise<void> {
  const match = /^vexen_vc_modal:(rename|limit):(\d{16,20})$/.exec(interaction.customId);
  if (!match) return;
  const action = match[1]!; const channelId = match[2]!;
  const context = await ownerContext(interaction);
  if (!context || context.active.channelId !== channelId) { await interaction.reply({ content: "⛔ Ya no eres propietario de este canal.", ephemeral: true }); return; }
  const value = interaction.fields.getTextInputValue("value");
  const database = getDatabasePool(); const schema = schemaIdentifier();
  if (action === "rename") {
    if (!context.policy.permissions.rename) { await interaction.reply({ content: "⛔ No puedes renombrar este canal.", ephemeral: true }); return; }
    const name = sanitizeChannelName(value);
    await context.channel.setName(name, `VEXEN Voz temporal · propietario ${interaction.user.id}`);
    await emitVoice(interaction.guildId, channelId, "temp_voice_renamed", { ownerUserId: interaction.user.id, name });
    await interaction.reply({ content: `✅ Nombre actualizado a **${name}**.`, ephemeral: true });
    return;
  }
  if (!context.policy.permissions.limit) { await interaction.reply({ content: "⛔ No puedes cambiar el límite.", ephemeral: true }); return; }
  const parsed = Number.parseInt(value, 10);
  const max = context.policy.maxUserLimit === 0 ? 99 : context.policy.maxUserLimit;
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > max) { await interaction.reply({ content: `❌ Usa un valor entre 0 y ${max}.`, ephemeral: true }); return; }
  await context.channel.setUserLimit(parsed, `VEXEN Voz temporal · propietario ${interaction.user.id}`);
  await database.query(`UPDATE ${schema}.temporary_voice_channels SET user_limit=$3,updated_at=NOW() WHERE guild_id=$1 AND channel_id=$2`, [interaction.guildId, channelId, parsed]);
  await emitVoice(interaction.guildId, channelId, "temp_voice_limit_changed", { ownerUserId: interaction.user.id, userLimit: parsed });
  await interaction.reply({ content: parsed === 0 ? "✅ Límite eliminado." : `✅ Límite actualizado a **${parsed}** usuarios.`, ephemeral: true });
}

async function handleRegionSelect(interaction: any): Promise<void> {
  const match = /^vexen_vc_region:(\d{16,20})$/.exec(interaction.customId);
  if (!match) return;
  const channelId = match[1]!;
  const context = await ownerContext(interaction);
  if (!context || context.active.channelId !== channelId || !context.policy.permissions.region) {
    await interaction.update({ content: "⛔ La operación ya no está permitida.", components: [] });
    return;
  }
  if (!("setRTCRegion" in context.channel)) {
    await interaction.update({ content: "ℹ️ Discord no permite cambiar la región de este canal.", components: [] });
    return;
  }
  const selected = String(interaction.values?.[0] ?? "auto");
  const region = selected === "auto" ? null : selected;
  await context.channel.setRTCRegion(region, `VEXEN Voz temporal · propietario ${interaction.user.id}`);
  await emitVoice(interaction.guildId, channelId, "temp_voice_region_changed", { ownerUserId: interaction.user.id, region: region ?? "auto" });
  await interaction.update({ content: region ? `🌍 Región actualizada a **${region}**.` : "🌍 Región configurada en **Automática**.", components: [] });
}

async function handleUserSelect(interaction: any): Promise<void> {
  const match = /^vexen_vc_user:(allow|block|invite|kick|transfer):(\d{16,20})$/.exec(interaction.customId);
  if (!match) return;
  const action = match[1]!; const channelId = match[2]!;
  const context = await ownerContext(interaction);
  if (!context || context.active.channelId !== channelId || (context.policy.permissions as any)[action] !== true) {
    await interaction.update({ content: "⛔ La operación ya no está permitida.", components: [] });
    return;
  }
  const userId = String(interaction.values?.[0] ?? "");
  if (!/^\d{16,20}$/.test(userId) || userId === interaction.user.id) {
    await interaction.update({ content: "❌ Selecciona otro usuario válido.", components: [] });
    return;
  }
  const target = await interaction.guild.members.fetch(userId).catch(() => null);
  if (!target) { await interaction.update({ content: "❌ El usuario ya no está en el servidor.", components: [] }); return; }
  const database = getDatabasePool(); const schema = schemaIdentifier();
  if (action === "transfer") {
    await transferOwner(interaction.guild, channelId, userId, interaction.user.id);
    await interaction.update({ content: `👑 Propiedad transferida a ${target}.`, components: [] });
    return;
  }
  if (action === "allow") {
    await context.channel.permissionOverwrites.edit(userId, { ViewChannel: true, Connect: true });
    await database.query(`DELETE FROM ${schema}.temporary_voice_permissions WHERE guild_id=$1 AND channel_id=$2 AND user_id=$3`, [interaction.guildId, channelId, userId]);
    await database.query(`INSERT INTO ${schema}.temporary_voice_permissions (guild_id,channel_id,user_id,permission_type) VALUES ($1,$2,$3,'allowed') ON CONFLICT DO NOTHING`, [interaction.guildId, channelId, userId]);
    await emitVoice(interaction.guildId, channelId, "temp_voice_user_allowed", { ownerUserId: interaction.user.id, userId });
    await interaction.update({ content: `✅ ${target} ahora puede entrar al canal.`, components: [] });
    return;
  }
  if (action === "block") {
    await context.channel.permissionOverwrites.edit(userId, { ViewChannel: false, Connect: false });
    if (target.voice.channelId === channelId) await target.voice.disconnect("Bloqueado por propietario de VC").catch(() => undefined);
    await database.query(`DELETE FROM ${schema}.temporary_voice_permissions WHERE guild_id=$1 AND channel_id=$2 AND user_id=$3`, [interaction.guildId, channelId, userId]);
    await database.query(`INSERT INTO ${schema}.temporary_voice_permissions (guild_id,channel_id,user_id,permission_type) VALUES ($1,$2,$3,'blocked') ON CONFLICT DO NOTHING`, [interaction.guildId, channelId, userId]);
    await emitVoice(interaction.guildId, channelId, "temp_voice_user_blocked", { ownerUserId: interaction.user.id, userId });
    await interaction.update({ content: `⛔ ${target} fue bloqueado del canal.`, components: [] });
    return;
  }
  if (action === "kick") {
    if (target.voice.channelId !== channelId) { await interaction.update({ content: "ℹ️ Ese usuario no está dentro de tu VC.", components: [] }); return; }
    await target.voice.disconnect("Expulsado por propietario de VC");
    await emitVoice(interaction.guildId, channelId, "temp_voice_user_kicked", { ownerUserId: interaction.user.id, userId });
    await interaction.update({ content: `👢 ${target} fue expulsado del canal.`, components: [] });
    return;
  }
  const invite = await context.channel.createInvite({ maxAge: 3600, maxUses: 1, unique: true, reason: `Invitación de VC por ${interaction.user.tag}` });
  await context.channel.permissionOverwrites.edit(userId, { ViewChannel: true, Connect: true });
  await target.send(`📨 ${interaction.user.tag} te invitó a su canal temporal en **${interaction.guild.name}**: ${invite.url}`).catch(() => undefined);
  await emitVoice(interaction.guildId, channelId, "temp_voice_user_invited", { ownerUserId: interaction.user.id, userId });
  await interaction.update({ content: `📨 Invitación preparada para ${target}.`, components: [] });
}

export async function adminCloseVoice(guild: Guild, channelId: string, actorId: string): Promise<Record<string, unknown>> {
  await deleteTemporaryVoice(guild, channelId, actorId, "Cerrado desde VEXEN CONTROL");
  return { channelId, closed: true };
}

export async function adminTransferVoice(guild: Guild, channelId: string, ownerUserId: string, actorId: string): Promise<Record<string, unknown>> {
  await transferOwner(guild, channelId, ownerUserId, actorId);
  return { channelId, ownerUserId };
}

export async function adminUpdateVoice(guild: Guild, channelId: string, payload: Record<string, unknown>, actorId: string): Promise<Record<string, unknown>> {
  const database = getDatabasePool(); const schema = schemaIdentifier();
  const active = await getActiveVoice(guild.id, channelId);
  if (!active) throw new Error("El canal temporal ya no está activo.");
  const channel = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId);
  if (!channel?.isVoiceBased()) throw new Error("El canal temporal ya no existe en Discord.");
  if (typeof payload.name === "string" && payload.name.trim()) await channel.setName(sanitizeChannelName(payload.name), `VEXEN CONTROL · Staff ${actorId}`);
  if (typeof payload.userLimit === "number") {
    await channel.setUserLimit(Math.max(0, Math.min(99, Math.trunc(payload.userLimit))), `VEXEN CONTROL · Staff ${actorId}`);
    await database.query(`UPDATE ${schema}.temporary_voice_channels SET user_limit=$3,updated_at=NOW() WHERE guild_id=$1 AND channel_id=$2`, [guild.id, channelId, Math.max(0, Math.min(99, Math.trunc(payload.userLimit)))]);
  }
  if (typeof payload.private === "boolean") {
    await channel.permissionOverwrites.edit(guild.roles.everyone.id, { ViewChannel: payload.private ? false : null, Connect: payload.private ? false : null });
    await database.query(`UPDATE ${schema}.temporary_voice_channels SET private=$3,updated_at=NOW() WHERE guild_id=$1 AND channel_id=$2`, [guild.id, channelId, payload.private]);
  }
  await addAuditLog({ guildId: guild.id, actorId, action: "temp_voice_admin_updated", targetType: "channel", targetId: channelId, metadata: payload });
  await emitVoice(guild.id, channelId, "temp_voice_admin_updated", { actorId, ...payload });
  return { channelId, ...payload };
}

async function reconcile(guild: Guild): Promise<void> {
  const database = getDatabasePool(); const schema = schemaIdentifier();
  const result = await database.query<{ channel_id: string }>(`SELECT channel_id::TEXT FROM ${schema}.temporary_voice_channels WHERE guild_id=$1`, [guild.id]);
  for (const row of result.rows) {
    const channel = guild.channels.cache.get(row.channel_id) ?? await guild.channels.fetch(row.channel_id).catch(() => null);
    if (!channel || !channel.isVoiceBased()) {
      await database.query(`DELETE FROM ${schema}.temporary_voice_permissions WHERE guild_id=$1 AND channel_id=$2`, [guild.id, row.channel_id]);
      await database.query(`DELETE FROM ${schema}.temporary_voice_channels WHERE guild_id=$1 AND channel_id=$2`, [guild.id, row.channel_id]);
      await emitVoice(guild.id, row.channel_id, "temp_voice_reconciled_removed", { reason: "discord_channel_missing" });
    } else if (channel.members.size === 0) {
      await scheduleEmptyDeletion(guild, channel.id);
    }
  }
}

export function startTemporaryVoiceSystem(client: Client, options: { mainGuildId: string | null; reconcileIntervalMs?: number }): () => void {
  const onVoiceStateUpdate = (oldState: VoiceState, newState: VoiceState) => {
    if (options.mainGuildId && newState.guild.id !== options.mainGuildId) return;
    void (async () => {
      const member = newState.member ?? oldState.member;
      if (!member) return;
      const settings = await loadVoiceSettings(newState.guild.id);
      if (settings.enabled && newState.channelId && newState.channelId === settings.creatorChannelId && oldState.channelId !== newState.channelId) {
        await handleCreate(member);
      }
      if (oldState.channelId && oldState.channelId !== newState.channelId) {
        const active = await getActiveVoice(oldState.guild.id, oldState.channelId);
        if (active) {
          await maybeTransferDepartedOwner(oldState);
          const channel = oldState.guild.channels.cache.get(oldState.channelId);
          if (channel?.isVoiceBased() && channel.members.size === 0) await scheduleEmptyDeletion(oldState.guild, oldState.channelId);
          else await updateActivePresence(oldState.guild, oldState.channelId);
        }
      }
      if (newState.channelId) {
        const active = await getActiveVoice(newState.guild.id, newState.channelId);
        if (active) {
          const timer = deleteTimers.get(newState.channelId);
          if (timer) { clearTimeout(timer); deleteTimers.delete(newState.channelId); }
          await updateActivePresence(newState.guild, newState.channelId);
        }
      }
    })().catch((error) => console.error("[VEXEN VOICE] voiceStateUpdate:", error));
  };

  const onInteraction = (interaction: any) => {
    if (!interaction.inGuild?.() || (options.mainGuildId && interaction.guildId !== options.mainGuildId)) return;
    void (async () => {
      if (interaction.isButton?.() && interaction.customId === "vexen_vc_manage") return showOwnerPanel(interaction);
      if (interaction.isButton?.() && interaction.customId.startsWith("vexen_vc:")) return handleOwnerButton(interaction);
      if (interaction.isModalSubmit?.() && interaction.customId.startsWith("vexen_vc_modal:")) return handleModal(interaction);
      if (interaction.isStringSelectMenu?.() && interaction.customId.startsWith("vexen_vc_region:")) return handleRegionSelect(interaction);
      if (interaction.isUserSelectMenu?.() && interaction.customId.startsWith("vexen_vc_user:")) return handleUserSelect(interaction);
    })().catch(async (error) => {
      console.error("[VEXEN VOICE] interacción:", error);
      const message = error instanceof Error ? error.message : "No se pudo completar la acción.";
      if (interaction.replied || interaction.deferred) await interaction.editReply({ content: `❌ ${message}`, components: [] }).catch(() => undefined);
      else await interaction.reply({ content: `❌ ${message}`, ephemeral: true }).catch(() => undefined);
    });
  };

  client.on(Events.VoiceStateUpdate, onVoiceStateUpdate);
  client.on(Events.InteractionCreate, onInteraction);

  const reconcileAll = async () => {
    if (!client.isReady() || !options.mainGuildId) return;
    const guild = client.guilds.cache.get(options.mainGuildId) ?? await client.guilds.fetch(options.mainGuildId).catch(() => null);
    if (guild) await reconcile(guild);
  };
  const timer = setInterval(() => void reconcileAll().catch((error) => console.error("[VEXEN VOICE] reconcile:", error)), Math.max(30_000, options.reconcileIntervalMs ?? 60_000));
  void reconcileAll();

  return () => {
    clearInterval(timer);
    for (const pending of deleteTimers.values()) clearTimeout(pending);
    deleteTimers.clear();
    client.off(Events.VoiceStateUpdate, onVoiceStateUpdate);
    client.off(Events.InteractionCreate, onInteraction);
  };
}
