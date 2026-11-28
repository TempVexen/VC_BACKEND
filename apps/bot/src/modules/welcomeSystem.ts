import type { Guild, GuildMember } from "discord.js";

import {
  addAuditLog,
  addControlEvent,
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

import { buildMessagePayload, type StoredMessage } from "./messagePayload.js";

function schemaIdentifier(): string {
  return `"${getDatabaseSchema().replaceAll('"', '""')}"`;
}

type WelcomeConfig = {
  public_enabled: boolean;
  public_channel_id: string | null;
  public_message_type: "text" | "embed";
  public_content: string;
  public_embed: Record<string, unknown>;
  dm_enabled: boolean;
  dm_message_type: "text" | "embed";
  dm_content: string;
  dm_embed: Record<string, unknown>;
};

async function loadConfig(guildId: string): Promise<WelcomeConfig | null> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const result = await database.query<WelcomeConfig>(
    `
      SELECT public_enabled, public_channel_id::TEXT, public_message_type,
             public_content, public_embed, dm_enabled, dm_message_type,
             dm_content, dm_embed
      FROM ${schema}.welcome_settings
      WHERE guild_id = $1
    `,
    [guildId]
  );
  return result.rows[0] ?? null;
}

async function roleNames(member: GuildMember, roleIds: string[]): Promise<string[]> {
  return roleIds
    .map((id) => member.guild.roles.cache.get(id)?.name)
    .filter((name): name is string => Boolean(name));
}

function variablesFor(member: GuildMember, verifiedRoles: string[]) {
  return {
    mention: `<@${member.id}>`,
    username: member.user.username,
    display_name: member.displayName,
    server: member.guild.name,
    members: member.guild.memberCount,
    avatar: member.displayAvatarURL({ size: 512 }),
    verified_roles: verifiedRoles.length > 0 ? verifiedRoles.join(", ") : "—"
  };
}

export async function sendPublicWelcome(
  guild: Guild,
  member: GuildMember,
  verifiedRoleIds: string[] = [],
  force = false
): Promise<{ sent: boolean; reason?: string }> {
  const config = await loadConfig(guild.id);
  if (!config || (!config.public_enabled && !force)) return { sent: false, reason: "disabled" };
  if (!config.public_channel_id) return { sent: false, reason: "channel_not_configured" };
  const channel = guild.channels.cache.get(config.public_channel_id) ?? await guild.channels.fetch(config.public_channel_id).catch(() => null);
  if (!channel?.isTextBased() || !("send" in channel)) return { sent: false, reason: "channel_unavailable" };
  const names = await roleNames(member, verifiedRoleIds);
  const message: StoredMessage = {
    type: config.public_message_type,
    content: config.public_content,
    embed: config.public_embed
  };
  await channel.send(buildMessagePayload(message, variablesFor(member, names)));
  return { sent: true };
}

export async function sendWelcomeDm(
  member: GuildMember,
  verifiedRoleIds: string[] = [],
  force = false
): Promise<{ sent: boolean; reason?: string }> {
  const config = await loadConfig(member.guild.id);
  if (!config || (!config.dm_enabled && !force)) return { sent: false, reason: "disabled" };
  const names = await roleNames(member, verifiedRoleIds);
  const message: StoredMessage = {
    type: config.dm_message_type,
    content: config.dm_content,
    embed: config.dm_embed
  };
  await member.send(buildMessagePayload(message, variablesFor(member, names)));
  return { sent: true };
}

export async function dispatchPostVerificationWelcome(
  member: GuildMember,
  verifiedRoleIds: string[] = []
): Promise<void> {
  const results = await Promise.allSettled([
    sendPublicWelcome(member.guild, member, verifiedRoleIds),
    sendWelcomeDm(member, verifiedRoleIds)
  ]);
  const [publicResult, dmResult] = results;

  if (publicResult.status === "fulfilled" && publicResult.value.sent) {
    await addControlEvent({ guildId: member.guild.id, topic: "welcome", entityId: member.id, eventType: "welcome_public_sent", payload: { message: `Bienvenida pública enviada a ${member.displayName}.` } });
  } else if (publicResult.status === "fulfilled") {
    await addControlEvent({ guildId: member.guild.id, topic: "welcome", entityId: member.id, eventType: "welcome_public_skipped", payload: { reason: publicResult.value.reason ?? "unknown", message: `Bienvenida pública omitida: ${publicResult.value.reason ?? "sin detalle"}.` } });
  } else {
    const message = publicResult.reason instanceof Error ? publicResult.reason.message : String(publicResult.reason);
    await addControlEvent({ guildId: member.guild.id, topic: "welcome", entityId: member.id, eventType: "welcome_public_failed", payload: { message } });
  }

  if (dmResult.status === "fulfilled" && dmResult.value.sent) {
    await addControlEvent({ guildId: member.guild.id, topic: "welcome", entityId: member.id, eventType: "welcome_dm_sent", payload: { message: `Inbox de bienvenida enviado a ${member.displayName}.` } });
  } else if (dmResult.status === "fulfilled") {
    await addControlEvent({ guildId: member.guild.id, topic: "welcome", entityId: member.id, eventType: "welcome_dm_skipped", payload: { reason: dmResult.value.reason ?? "unknown", message: `Inbox de bienvenida omitido: ${dmResult.value.reason ?? "sin detalle"}.` } });
  } else {
    const message = dmResult.reason instanceof Error ? dmResult.reason.message : String(dmResult.reason);
    await addControlEvent({ guildId: member.guild.id, topic: "welcome", entityId: member.id, eventType: "welcome_dm_failed", payload: { message } });
  }

  await addAuditLog({
    guildId: member.guild.id,
    actorId: member.id,
    action: "welcome_post_verification_processed",
    targetType: "member",
    targetId: member.id,
    metadata: {
      public: publicResult.status === "fulfilled" ? publicResult.value : { sent: false, reason: "error" },
      dm: dmResult.status === "fulfilled" ? dmResult.value : { sent: false, reason: "error" }
    }
  });
}
