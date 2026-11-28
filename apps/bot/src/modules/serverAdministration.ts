import {
  ChannelType,
  Constants,
  OverwriteType,
  type Client,
  type Guild,
  type GuildBasedChannel
} from "discord.js";

import {
  addAuditLog,
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

type AdminActionRow = {
  id: string;
  guild_id: string;
  actor_id: string;
  action_type: string;
  payload: Record<string, any>;
  snapshot_id: string | null;
};

type WorkerOptions = {
  mainGuildId: string | null;
  intervalMs?: number;
  syncIntervalMs?: number;
};

function schemaIdentifier(): string {
  const schema = getDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

function toStringId(value: unknown): string | null {
  const id = String(value ?? "").trim();
  return /^\d{16,20}$/.test(id) ? id : null;
}

function channelPosition(channel: GuildBasedChannel): number {
  if ("position" in channel && typeof channel.position === "number") {
    return channel.position;
  }
  if ("rawPosition" in channel && typeof channel.rawPosition === "number") {
    return channel.rawPosition;
  }
  return 0;
}

function serializeOverwrite(overwrite: any) {
  return {
    id: String(overwrite.id),
    type: Number(overwrite.type),
    allow: overwrite.allow?.bitfield?.toString?.() ?? "0",
    deny: overwrite.deny?.bitfield?.toString?.() ?? "0"
  };
}

function serializeEmojiIdentifier(emoji: any) {
  if (!emoji) return null;
  return {
    id: emoji.id ? String(emoji.id) : null,
    name: emoji.name ?? null,
    animated: Boolean(emoji.animated ?? false)
  };
}

async function safeCollection<T>(loader: () => Promise<any>): Promise<T[]> {
  try {
    const collection = await loader();
    return [...collection.values()] as T[];
  } catch {
    return [];
  }
}

export async function captureAdministrativeState(guild: Guild): Promise<Record<string, unknown>> {
  await guild.channels.fetch().catch(() => undefined);
  await guild.roles.fetch().catch(() => undefined);

  const emojis = await safeCollection<any>(() => guild.emojis.fetch());
  const stickers = await safeCollection<any>(() => guild.stickers.fetch());
  const autoModerationRules = await safeCollection<any>(() => guild.autoModerationRules.fetch());
  const scheduledEvents = await safeCollection<any>(() => guild.scheduledEvents.fetch());
  const integrations = await safeCollection<any>(() => guild.fetchIntegrations());
  const webhooks = await safeCollection<any>(() => guild.fetchWebhooks());
  const onboarding = await guild.fetchOnboarding().catch(() => null);
  const welcomeScreen = await guild.fetchWelcomeScreen().catch(() => null);
  const widgetSettings = await guild.fetchWidgetSettings().catch(() => null);
  const vanityData = await guild.fetchVanityData().catch(() => null);

  const roles = [...guild.roles.cache.values()]
    .sort((a, b) => b.position - a.position)
    .map((role) => ({
      id: role.id,
      name: role.name,
      color: role.colors?.primaryColor ?? role.color,
      colors: {
        primaryColor: role.colors?.primaryColor ?? role.color,
        secondaryColor: role.colors?.secondaryColor ?? null,
        tertiaryColor: role.colors?.tertiaryColor ?? null
      },
      position: role.position,
      rawPosition: role.rawPosition,
      permissions: role.permissions.bitfield.toString(),
      managed: role.managed,
      mentionable: role.mentionable,
      hoist: role.hoist,
      unicodeEmoji: role.unicodeEmoji ?? null,
      iconUrl: role.iconURL({ size: 256 }) ?? null,
      tags: role.tags ?? null
    }));

  const channels = [...guild.channels.cache.values()]
    .sort((a, b) => {
      const parentA = a.parent?.position ?? -1;
      const parentB = b.parent?.position ?? -1;
      if (parentA !== parentB) return parentA - parentB;
      return channelPosition(a) - channelPosition(b);
    })
    .map((channel: any) => ({
      id: channel.id,
      name: channel.name,
      type: channel.type,
      position: channel.position ?? channel.rawPosition ?? 0,
      rawPosition: channel.rawPosition ?? channel.position ?? 0,
      parentId: channel.parentId ?? null,
      nsfw: Boolean(channel.nsfw ?? false),
      topic: channel.topic ?? null,
      rateLimitPerUser: channel.rateLimitPerUser ?? 0,
      bitrate: channel.bitrate ?? null,
      userLimit: channel.userLimit ?? null,
      rtcRegion: channel.rtcRegion ?? null,
      videoQualityMode: channel.videoQualityMode ?? null,
      defaultAutoArchiveDuration: channel.defaultAutoArchiveDuration ?? null,
      defaultThreadRateLimitPerUser: channel.defaultThreadRateLimitPerUser ?? null,
      defaultForumLayout: channel.defaultForumLayout ?? null,
      defaultSortOrder: channel.defaultSortOrder ?? null,
      availableTags: Array.isArray(channel.availableTags)
        ? channel.availableTags.map((tag: any) => ({
            id: tag.id,
            name: tag.name,
            moderated: Boolean(tag.moderated),
            emojiId: tag.emoji?.id ?? null,
            emojiName: tag.emoji?.name ?? null
          }))
        : [],
      permissionOverwrites: channel.permissionOverwrites?.cache
        ? [...channel.permissionOverwrites.cache.values()].map(serializeOverwrite)
        : []
    }));

  return {
    version: 2,
    capturedAt: new Date().toISOString(),
    guild: {
      id: guild.id,
      name: guild.name,
      description: guild.description ?? null,
      iconUrl: guild.iconURL({ size: 1024 }) ?? null,
      bannerUrl: guild.bannerURL({ size: 2048 }) ?? null,
      splashUrl: guild.splashURL({ size: 2048 }) ?? null,
      discoverySplashUrl: guild.discoverySplashURL({ size: 2048 }) ?? null,
      ownerId: guild.ownerId,
      preferredLocale: guild.preferredLocale,
      verificationLevel: guild.verificationLevel,
      defaultMessageNotifications: guild.defaultMessageNotifications,
      explicitContentFilter: guild.explicitContentFilter,
      afkChannelId: guild.afkChannelId,
      afkTimeout: guild.afkTimeout,
      systemChannelId: guild.systemChannelId,
      rulesChannelId: guild.rulesChannelId,
      publicUpdatesChannelId: guild.publicUpdatesChannelId,
      safetyAlertsChannelId: guild.safetyAlertsChannelId,
      premiumProgressBarEnabled: guild.premiumProgressBarEnabled,
      systemChannelFlags: guild.systemChannelFlags?.bitfield?.toString?.() ?? "0",
      premiumTier: guild.premiumTier,
      premiumSubscriptionCount: guild.premiumSubscriptionCount,
      mfaLevel: guild.mfaLevel,
      nsfwLevel: guild.nsfwLevel,
      vanityUrlCode: vanityData?.code ?? null,
      features: [...guild.features]
    },
    roles,
    channels,
    emojis: emojis.map((emoji) => ({
      id: emoji.id,
      name: emoji.name,
      animated: emoji.animated,
      managed: emoji.managed,
      available: emoji.available,
      url: emoji.imageURL({ size: 256 }),
      roleIds: emoji.roles?.cache ? [...emoji.roles.cache.keys()] : []
    })),
    stickers: stickers.map((sticker) => ({
      id: sticker.id,
      name: sticker.name,
      description: sticker.description ?? null,
      tags: sticker.tags,
      format: sticker.format,
      url: sticker.url
    })),
    autoModerationRules: autoModerationRules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      eventType: rule.eventType,
      triggerType: rule.triggerType,
      triggerMetadata: rule.triggerMetadata,
      actions: rule.actions,
      exemptRoleIds: [...rule.exemptRoles.keys()],
      exemptChannelIds: [...rule.exemptChannels.keys()]
    })),
    scheduledEvents: scheduledEvents.map((event) => ({
      id: event.id,
      name: event.name,
      description: event.description ?? null,
      scheduledStartAt: event.scheduledStartAt?.toISOString() ?? null,
      scheduledEndAt: event.scheduledEndAt?.toISOString() ?? null,
      privacyLevel: event.privacyLevel,
      entityType: event.entityType,
      status: event.status,
      channelId: event.channelId,
      entityMetadata: event.entityMetadata ?? null,
      recurrenceRule: event.recurrenceRule ?? null,
      imageUrl: event.coverImageURL({ size: 1024 }) ?? null
    })),
    onboarding: onboarding ? {
      enabled: onboarding.enabled,
      mode: onboarding.mode,
      defaultChannelIds: [...onboarding.defaultChannels.keys()],
      prompts: [...onboarding.prompts.values()].map((prompt: any) => ({
        id: String(prompt.id),
        title: prompt.title,
        type: prompt.type,
        singleSelect: Boolean(prompt.singleSelect),
        required: Boolean(prompt.required),
        inOnboarding: Boolean(prompt.inOnboarding),
        options: [...prompt.options.values()].map((option: any) => ({
          id: String(option.id),
          title: option.title,
          description: option.description ?? null,
          channelIds: [...option.channels.keys()],
          roleIds: [...option.roles.keys()],
          emoji: serializeEmojiIdentifier(option.emoji)
        }))
      }))
    } : null,
    welcomeScreen: welcomeScreen ? {
      enabled: welcomeScreen.enabled,
      description: welcomeScreen.description ?? null,
      channels: [...welcomeScreen.welcomeChannels.values()].map((entry: any) => ({
        channelId: String(entry.channelId),
        description: entry.description,
        emoji: serializeEmojiIdentifier(entry.emoji)
      }))
    } : null,
    widget: widgetSettings ? {
      enabled: Boolean(widgetSettings.enabled),
      channelId: widgetSettings.channel?.id ?? null
    } : null,
    integrations: integrations.map((integration: any) => ({
      id: String(integration.id),
      name: integration.name,
      type: integration.type,
      enabled: integration.enabled,
      roleId: integration.role?.id ?? null,
      account: integration.account ? {
        id: String(integration.account.id ?? ""),
        name: integration.account.name ?? null
      } : null,
      application: integration.application ? {
        id: String(integration.application.id ?? ""),
        name: integration.application.name ?? null
      } : null
    })),
    webhooks: webhooks.map((webhook: any) => ({
      id: String(webhook.id),
      type: webhook.type,
      name: webhook.name ?? null,
      channelId: webhook.channelId ?? null,
      applicationId: webhook.applicationId ?? null,
      avatarUrl: typeof webhook.avatarURL === "function" ? webhook.avatarURL({ size: 256 }) : null,
      sourceGuildId: webhook.sourceGuild?.id ?? null,
      sourceChannelId: webhook.sourceChannel?.id ?? null
    }))
  };
}

async function persistAdministrativeState(guild: Guild): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const state = await captureAdministrativeState(guild);

  await database.query(
    `
      INSERT INTO ${schema}.guild_admin_state (guild_id, state, updated_at)
      VALUES ($1, $2::jsonb, NOW())
      ON CONFLICT (guild_id)
      DO UPDATE SET state = EXCLUDED.state, updated_at = NOW()
    `,
    [guild.id, JSON.stringify(state)]
  );
}

function assertEditableRole(guild: Guild, roleId: string): any {
  const role = guild.roles.cache.get(roleId);
  if (!role) throw new Error(`El rol ${roleId} no existe.`);
  if (role.id === guild.id) throw new Error("No se puede modificar @everyone mediante esta acción.");
  if (role.managed) throw new Error(`El rol ${role.name} está administrado por Discord o una integración.`);
  if (!role.editable) throw new Error(`VEXEN no puede editar el rol ${role.name} por jerarquía.`);
  return role;
}

async function executeUpdateGuild(guild: Guild, payload: Record<string, any>) {
  const options: any = { reason: "VEXEN Control · administración" };
  const allowedKeys = [
    "name",
    "description",
    "verificationLevel",
    "defaultMessageNotifications",
    "explicitContentFilter",
    "afkTimeout",
    "preferredLocale",
    "premiumProgressBarEnabled"
  ];

  for (const key of allowedKeys) {
    if (payload[key] !== undefined) options[key] = payload[key];
  }

  for (const key of ["afkChannelId", "systemChannelId", "rulesChannelId", "publicUpdatesChannelId", "safetyAlertsChannelId"]) {
    if (payload[key] !== undefined) options[key] = payload[key] || null;
  }

  if (payload.iconUrl !== undefined) options.icon = await fetchAssetBuffer(payload.iconUrl);
  if (payload.bannerUrl !== undefined) options.banner = await fetchAssetBuffer(payload.bannerUrl);

  await guild.edit(options);
  return { guildId: guild.id };
}

function categoryChannels(guild: Guild, excludeId?: string) {
  return [...guild.channels.cache.values()]
    .filter((channel: any) => channel.type === ChannelType.GuildCategory && channel.id !== excludeId)
    .sort((a: any, b: any) => (a.position ?? 0) - (b.position ?? 0));
}

function resolveCategoryPosition(
  guild: Guild,
  payload: Record<string, any>,
  excludeId?: string
): number | undefined {
  if (Number.isFinite(Number(payload.position)) && !payload.positionMode) {
    return Number(payload.position);
  }

  const categories: any[] = categoryChannels(guild, excludeId);
  const mode = String(payload.positionMode ?? "end");
  if (categories.length === 0) return 0;

  if (mode === "start") {
    return Number(categories[0]?.position ?? 0);
  }
  if (mode === "end") {
    return Number(categories[categories.length - 1]?.position ?? 0) + 1;
  }
  if (mode === "before" || mode === "after") {
    const referenceId = toStringId(payload.referenceCategoryId);
    const reference: any = referenceId ? guild.channels.cache.get(referenceId) : null;
    if (reference?.type === ChannelType.GuildCategory && reference.id !== excludeId) {
      return Number(reference.position ?? 0) + (mode === "after" ? 1 : 0);
    }
  }
  if (mode === "exact") {
    const ordinal = Math.max(1, Math.floor(Number(payload.exactPosition) || 1));
    const index = Math.min(ordinal - 1, categories.length);
    if (index >= categories.length) {
      return Number(categories[categories.length - 1]?.position ?? 0) + 1;
    }
    return Number(categories[index]?.position ?? 0);
  }
  return Number(categories[categories.length - 1]?.position ?? 0) + 1;
}

async function executeCreateCategory(guild: Guild, payload: Record<string, any>) {
  const name = String(payload.name ?? "Nueva categoría").trim().slice(0, 100);
  if (!name) throw new Error("El nombre de la categoría es obligatorio.");

  const copyFromId = toStringId(payload.copyPermissionsFrom);
  const source: any = copyFromId ? guild.channels.cache.get(copyFromId) : null;
  const permissionOverwrites = source?.type === ChannelType.GuildCategory
    ? [...source.permissionOverwrites.cache.values()].map((overwrite: any) => ({
        id: overwrite.id,
        type: overwrite.type,
        allow: overwrite.allow.bitfield,
        deny: overwrite.deny.bitfield
      }))
    : undefined;

  const channel: any = await guild.channels.create({
    name,
    type: ChannelType.GuildCategory,
    permissionOverwrites
  });

  const targetPosition = resolveCategoryPosition(guild, payload, channel.id);
  if (targetPosition !== undefined && typeof channel.setPosition === "function") {
    await channel.setPosition(targetPosition);
  }

  return { createdIds: [channel.id], categoryId: channel.id, position: channel.position };
}

async function executeCreateCategoryAndChannel(guild: Guild, payload: Record<string, any>) {
  const categoryPayload = payload.category ?? {};
  const categoryResult: any = await executeCreateCategory(guild, categoryPayload);
  const categoryId = String(categoryResult.categoryId ?? categoryResult.createdIds?.[0]);
  const channelPayload = { ...(payload.channel ?? {}), parentId: categoryId };
  const channelResult: any = await executeCreateChannel(guild, channelPayload);
  return {
    categoryId,
    channelId: channelResult.createdIds?.[0] ?? null,
    createdIds: [...(categoryResult.createdIds ?? []), ...(channelResult.createdIds ?? [])]
  };
}

async function executeCreateCategoryAndMoveChannels(guild: Guild, payload: Record<string, any>) {
  const categoryPayload = payload.category ?? {};
  const categoryResult: any = await executeCreateCategory(guild, categoryPayload);
  const categoryId = String(categoryResult.categoryId ?? categoryResult.createdIds?.[0]);
  const channelIds = Array.isArray(payload.channelIds) ? payload.channelIds.map(String) : [];
  const channels: any[] = [];
  for (const channelId of channelIds) {
    const channel: any = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId);
    if (channel && channel.type !== ChannelType.GuildCategory && typeof channel.setParent === "function") {
      channels.push(channel);
    }
  }
  channels.sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0));
  for (let index = 0; index < channels.length; index += 1) {
    const channel = channels[index];
    await channel.setParent(categoryId, { lockPermissions: Boolean(payload.syncPermissions) });
    if (typeof channel.setPosition === "function") {
      await channel.setPosition(index);
    }
  }
  return { categoryId, movedIds: channels.map((channel) => channel.id), createdIds: categoryResult.createdIds ?? [] };
}

async function executeCreateChannel(guild: Guild, payload: Record<string, any>) {
  const name = String(payload.name ?? "nuevo-canal").trim().slice(0, 100);
  const type = Number(payload.channelType);
  const allowed = new Set([
    ChannelType.GuildText,
    ChannelType.GuildAnnouncement,
    ChannelType.GuildVoice,
    ChannelType.GuildForum,
    ChannelType.GuildStageVoice
  ]);

  if (!name) throw new Error("El nombre del canal es obligatorio.");
  if (!allowed.has(type)) throw new Error("Tipo de canal no compatible.");

  const parent = toStringId(payload.parentId);
  const options: any = {
    name,
    type,
    parent: parent ?? undefined,
    position: Number.isFinite(Number(payload.position)) ? Number(payload.position) : undefined
  };

  if (type === ChannelType.GuildText || type === ChannelType.GuildAnnouncement || type === ChannelType.GuildForum) {
    options.topic = payload.topic == null ? undefined : String(payload.topic).slice(0, 1024);
    options.nsfw = Boolean(payload.nsfw);
    options.rateLimitPerUser = Math.max(0, Math.min(21600, Number(payload.rateLimitPerUser ?? 0)));
  }

  if (type === ChannelType.GuildVoice || type === ChannelType.GuildStageVoice) {
    options.bitrate = Number.isFinite(Number(payload.bitrate)) ? Number(payload.bitrate) : undefined;
    options.userLimit = Number.isFinite(Number(payload.userLimit)) ? Number(payload.userLimit) : undefined;
  }

  const channel = await guild.channels.create(options);
  return { createdIds: [channel.id] };
}

async function executeUpdateChannels(guild: Guild, payload: Record<string, any>) {
  const channelIds = Array.isArray(payload.channelIds) ? payload.channelIds.map(String) : [];
  const changes = payload.changes ?? {};
  const updatedIds: string[] = [];

  for (const channelId of channelIds) {
    const channel: any = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId);
    if (!channel) continue;

    const editOptions: any = {};
    if (channelIds.length === 1 && typeof changes.name === "string" && changes.name.trim()) {
      editOptions.name = changes.name.trim().slice(0, 100);
    }
    if (typeof changes.topic === "string" && "topic" in channel) editOptions.topic = changes.topic.slice(0, 1024);
    if (typeof changes.nsfw === "boolean" && "nsfw" in channel) editOptions.nsfw = changes.nsfw;
    if (Number.isFinite(Number(changes.rateLimitPerUser)) && "rateLimitPerUser" in channel) {
      editOptions.rateLimitPerUser = Math.max(0, Math.min(21600, Number(changes.rateLimitPerUser)));
    }
    if (Number.isFinite(Number(changes.bitrate)) && "bitrate" in channel) editOptions.bitrate = Number(changes.bitrate);
    if (Number.isFinite(Number(changes.userLimit)) && "userLimit" in channel) editOptions.userLimit = Number(changes.userLimit);

    if (Object.keys(editOptions).length > 0 && typeof channel.edit === "function") {
      await channel.edit(editOptions);
    }

    if (changes.parentId !== undefined && typeof channel.setParent === "function") {
      const parentId = changes.parentId ? String(changes.parentId) : null;
      await channel.setParent(parentId, { lockPermissions: Boolean(changes.syncPermissions) });
    } else if (changes.syncPermissions && typeof channel.lockPermissions === "function") {
      await channel.lockPermissions();
    }

    if (channel.type === ChannelType.GuildCategory && changes.positionMode && typeof channel.setPosition === "function") {
      const targetPosition = resolveCategoryPosition(guild, changes, channel.id);
      if (targetPosition !== undefined) await channel.setPosition(targetPosition);
    } else if (Number.isFinite(Number(changes.position)) && typeof channel.setPosition === "function") {
      await channel.setPosition(Number(changes.position));
    }

    updatedIds.push(channel.id);
  }

  return { updatedIds };
}

async function executeDeleteChannels(guild: Guild, payload: Record<string, any>) {
  const requested = new Set(Array.isArray(payload.channelIds) ? payload.channelIds.map(String) : []);

  if (payload.includeChildren) {
    for (const id of [...requested]) {
      const channel: any = guild.channels.cache.get(id);
      if (channel?.type === ChannelType.GuildCategory) {
        for (const child of channel.children.cache.values()) requested.add(child.id);
      }
    }
  }

  const channels = [...requested]
    .map((id) => guild.channels.cache.get(id))
    .filter((channel): channel is GuildBasedChannel => channel !== undefined)
    .sort((a: any, b: any) => (a.type === ChannelType.GuildCategory ? 1 : 0) - (b.type === ChannelType.GuildCategory ? 1 : 0));

  const deletedIds: string[] = [];
  for (const channel of channels) {
    await channel.delete(`VEXEN Control · administración`);
    deletedIds.push(channel.id);
  }

  return { deletedIds };
}

async function executeSetChannelOverwrites(guild: Guild, payload: Record<string, any>) {
  const channelId = String(payload.channelId ?? "");
  const channel: any = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId);
  if (!channel?.permissionOverwrites) throw new Error("El canal no admite permission overwrites.");

  const overwrites = Array.isArray(payload.overwrites) ? payload.overwrites : [];
  await channel.permissionOverwrites.set(
    overwrites.map((overwrite: any) => ({
      id: String(overwrite.id),
      type: Number(overwrite.type) === 1 ? OverwriteType.Member : OverwriteType.Role,
      allow: BigInt(String(overwrite.allow ?? "0")),
      deny: BigInt(String(overwrite.deny ?? "0"))
    })),
    "VEXEN Control · edición de permisos"
  );

  return { channelId, overwriteCount: overwrites.length };
}

function roleColorsFromPayload(guild: Guild, payload: Record<string, any>): { primaryColor: number; secondaryColor?: number; tertiaryColor?: number } {
  const style = String(payload.colorStyle ?? "solid");
  const primaryColor = Number.isFinite(Number(payload.primaryColor ?? payload.color))
    ? Number(payload.primaryColor ?? payload.color)
    : 0;

  if (style === "solid") {
    return { primaryColor };
  }

  if (!guild.features.includes("ENHANCED_ROLE_COLORS" as any)) {
    throw new Error("El servidor no tiene habilitados los Estilos de Rol Mejorados de Discord.");
  }

  if (style === "gradient") {
    const secondaryColor = Number.isFinite(Number(payload.secondaryColor))
      ? Number(payload.secondaryColor)
      : primaryColor;
    return { primaryColor, secondaryColor };
  }

  if (style === "holographic") {
    return {
      primaryColor: Constants.HolographicStyle.Primary,
      secondaryColor: Constants.HolographicStyle.Secondary,
      tertiaryColor: Constants.HolographicStyle.Tertiary
    };
  }

  throw new Error("Estilo de color de rol no compatible.");
}

function roleColorsFromSnapshot(guild: Guild, roleData: any): { primaryColor: number; secondaryColor?: number; tertiaryColor?: number } {
  const colors = roleData?.colors;
  const primaryColor = Number(colors?.primaryColor ?? roleData?.color ?? 0);
  const secondaryColor = colors?.secondaryColor == null ? null : Number(colors.secondaryColor);
  const tertiaryColor = colors?.tertiaryColor == null ? null : Number(colors.tertiaryColor);

  if (!guild.features.includes("ENHANCED_ROLE_COLORS" as any)) {
    return { primaryColor };
  }

  if (tertiaryColor != null) {
    return {
      primaryColor: Constants.HolographicStyle.Primary,
      secondaryColor: Constants.HolographicStyle.Secondary,
      tertiaryColor: Constants.HolographicStyle.Tertiary
    };
  }

  return secondaryColor == null
    ? { primaryColor }
    : { primaryColor, secondaryColor };
}

async function executeCreateRole(guild: Guild, payload: Record<string, any>) {
  const name = String(payload.name ?? "Nuevo rol").trim().slice(0, 100);
  const role = await guild.roles.create({
    name,
    colors: roleColorsFromPayload(guild, payload),
    hoist: Boolean(payload.hoist),
    mentionable: Boolean(payload.mentionable),
    permissions: BigInt(String(payload.permissions ?? "0")),
    reason: "VEXEN Control · administración"
  });

  if (Number.isFinite(Number(payload.position))) {
    await role.setPosition(Number(payload.position));
  }

  return { createdIds: [role.id] };
}

async function executeUpdateRoles(guild: Guild, payload: Record<string, any>) {
  const roleIds = Array.isArray(payload.roleIds) ? payload.roleIds.map(String) : [];
  const changes = payload.changes ?? {};
  const updatedIds: string[] = [];

  for (const roleId of roleIds) {
    const role = assertEditableRole(guild, roleId);
    const editOptions: any = { reason: "VEXEN Control · administración" };

    if (roleIds.length === 1 && typeof changes.name === "string" && changes.name.trim()) editOptions.name = changes.name.trim().slice(0, 100);
    if (changes.colorStyle !== undefined || changes.primaryColor !== undefined || changes.color !== undefined) {
      editOptions.colors = roleColorsFromPayload(guild, changes);
    }
    if (typeof changes.hoist === "boolean") editOptions.hoist = changes.hoist;
    if (typeof changes.mentionable === "boolean") editOptions.mentionable = changes.mentionable;
    if (changes.permissions !== undefined) editOptions.permissions = BigInt(String(changes.permissions));

    if (Object.keys(editOptions).length > 1) await role.edit(editOptions);
    if (Number.isFinite(Number(changes.position))) await role.setPosition(Number(changes.position));
    updatedIds.push(role.id);
  }

  return { updatedIds };
}

async function executeDeleteRoles(guild: Guild, payload: Record<string, any>) {
  const roleIds = Array.isArray(payload.roleIds) ? payload.roleIds.map(String) : [];
  const deletedIds: string[] = [];

  for (const roleId of roleIds) {
    const role = assertEditableRole(guild, roleId);
    await role.delete("VEXEN Control · eliminación administrativa");
    deletedIds.push(roleId);
  }

  return { deletedIds };
}

async function fetchAssetBuffer(url: string | null | undefined): Promise<Buffer | undefined> {
  if (!url) return undefined;
  try {
    const response = await fetch(url);
    if (!response.ok) return undefined;
    return Buffer.from(await response.arrayBuffer());
  } catch {
    return undefined;
  }
}

function remapEmojiIdentifier(emoji: any, emojiMap: Map<string, string>): string | null {
  if (!emoji) return null;
  if (emoji.id) return emojiMap.get(String(emoji.id)) ?? String(emoji.id);
  return emoji.name ? String(emoji.name) : null;
}

async function restoreExpressions(
  guild: Guild,
  snapshot: any,
  mode: "merge" | "exact",
  roleMap: Map<string, string>,
  report: Record<string, unknown>
): Promise<Map<string, string>> {
  const emojiMap = new Map<string, string>();
  const wantedEmojiIds = new Set<string>();
  const wantedStickerIds = new Set<string>();

  await guild.emojis.fetch().catch(() => undefined);
  await guild.stickers.fetch().catch(() => undefined);

  for (const emojiData of Array.isArray(snapshot.emojis) ? snapshot.emojis : []) {
    const oldId = String(emojiData.id);
    if (emojiData.managed) {
      (report.skipped as string[]).push(`managed-emoji:${emojiData.name ?? oldId}`);
      continue;
    }

    let emoji: any = guild.emojis.cache.get(oldId);
    if (!emoji) {
      emoji = guild.emojis.cache.find((item: any) => !item.managed && item.name === emojiData.name) ?? null;
    }

    const mappedRoles = (emojiData.roleIds ?? [])
      .map((id: string) => roleMap.get(String(id)) ?? String(id))
      .filter((id: string) => guild.roles.cache.has(id));

    if (emoji) {
      await emoji.edit({
        name: emojiData.name,
        roles: mappedRoles,
        reason: "VEXEN Control · restauración de emojis"
      } as any).catch(() => undefined);
    } else {
      const attachment = await fetchAssetBuffer(emojiData.url);
      if (!attachment) {
        (report.skipped as string[]).push(`emoji-asset-unavailable:${emojiData.name ?? oldId}`);
        continue;
      }
      emoji = await guild.emojis.create({
        attachment,
        name: String(emojiData.name ?? "vexen_emoji").slice(0, 32),
        roles: mappedRoles,
        reason: "VEXEN Control · restauración de emojis"
      } as any).catch(() => null);
    }

    if (emoji) {
      emojiMap.set(oldId, emoji.id);
      wantedEmojiIds.add(emoji.id);
    }
  }

  if (mode === "exact") {
    for (const emoji of guild.emojis.cache.values()) {
      if (emoji.managed || wantedEmojiIds.has(emoji.id)) continue;
      await guild.emojis.delete(emoji.id, "VEXEN Control · restauración exacta de emojis").catch(() => undefined);
    }
  }

  for (const stickerData of Array.isArray(snapshot.stickers) ? snapshot.stickers : []) {
    const oldId = String(stickerData.id);
    let sticker: any = guild.stickers.cache.get(oldId);
    if (!sticker) sticker = guild.stickers.cache.find((item: any) => item.name === stickerData.name) ?? null;

    if (sticker) {
      await guild.stickers.edit(sticker.id, {
        name: String(stickerData.name ?? "VEXEN Sticker").slice(0, 30),
        description: stickerData.description ?? null,
        tags: String(stickerData.tags ?? "vexen").slice(0, 200),
        reason: "VEXEN Control · restauración de stickers"
      } as any).catch(() => undefined);
    } else {
      const file = await fetchAssetBuffer(stickerData.url);
      if (!file) {
        (report.skipped as string[]).push(`sticker-asset-unavailable:${stickerData.name ?? oldId}`);
        continue;
      }
      sticker = await guild.stickers.create({
        file,
        name: String(stickerData.name ?? "VEXEN Sticker").slice(0, 30),
        description: stickerData.description ?? null,
        tags: String(stickerData.tags ?? "vexen").slice(0, 200),
        reason: "VEXEN Control · restauración de stickers"
      } as any).catch(() => null);
    }
    if (sticker) wantedStickerIds.add(sticker.id);
  }

  if (mode === "exact") {
    for (const sticker of guild.stickers.cache.values()) {
      if (wantedStickerIds.has(sticker.id)) continue;
      await guild.stickers.delete(sticker.id, "VEXEN Control · restauración exacta de stickers").catch(() => undefined);
    }
  }

  (report.restored as string[]).push("expressions");
  return emojiMap;
}

async function restoreCommunityFeatures(
  guild: Guild,
  snapshot: any,
  channelMap: Map<string, string>,
  roleMap: Map<string, string>,
  emojiMap: Map<string, string>,
  report: Record<string, unknown>
) {
  if (snapshot.welcomeScreen) {
    const welcomeChannels = (snapshot.welcomeScreen.channels ?? [])
      .map((item: any) => {
        const channel = channelMap.get(String(item.channelId)) ?? String(item.channelId);
        if (!guild.channels.cache.has(channel)) return null;
        return {
          channel,
          description: String(item.description ?? "").slice(0, 140),
          emoji: remapEmojiIdentifier(item.emoji, emojiMap) ?? undefined
        };
      })
      .filter(Boolean);

    await guild.editWelcomeScreen({
      enabled: Boolean(snapshot.welcomeScreen.enabled),
      description: snapshot.welcomeScreen.description ?? null,
      welcomeChannels
    } as any).then(() => {
      (report.restored as string[]).push("welcome-screen");
    }).catch(() => {
      (report.skipped as string[]).push("welcome-screen:not-supported-or-insufficient-permissions");
    });
  }

  if (snapshot.onboarding) {
    const prompts = (snapshot.onboarding.prompts ?? []).map((prompt: any) => ({
      title: prompt.title,
      type: prompt.type,
      singleSelect: Boolean(prompt.singleSelect),
      required: Boolean(prompt.required),
      inOnboarding: Boolean(prompt.inOnboarding),
      options: (prompt.options ?? []).map((option: any) => ({
        title: option.title,
        description: option.description ?? null,
        channels: (option.channelIds ?? [])
          .map((id: string) => channelMap.get(String(id)) ?? String(id))
          .filter((id: string) => guild.channels.cache.has(id)),
        roles: (option.roleIds ?? [])
          .map((id: string) => roleMap.get(String(id)) ?? String(id))
          .filter((id: string) => guild.roles.cache.has(id)),
        emoji: remapEmojiIdentifier(option.emoji, emojiMap) ?? undefined
      }))
    }));

    await guild.editOnboarding({
      enabled: Boolean(snapshot.onboarding.enabled),
      mode: snapshot.onboarding.mode,
      defaultChannels: (snapshot.onboarding.defaultChannelIds ?? [])
        .map((id: string) => channelMap.get(String(id)) ?? String(id))
        .filter((id: string) => guild.channels.cache.has(id)),
      prompts,
      reason: "VEXEN Control · restauración de onboarding"
    } as any).then(() => {
      (report.restored as string[]).push("onboarding");
    }).catch(() => {
      (report.skipped as string[]).push("onboarding:not-supported-or-insufficient-permissions");
    });
  }

  if (snapshot.widget) {
    const mappedChannel = snapshot.widget.channelId
      ? channelMap.get(String(snapshot.widget.channelId)) ?? String(snapshot.widget.channelId)
      : null;
    await guild.setWidgetSettings({
      enabled: Boolean(snapshot.widget.enabled),
      channel: mappedChannel && guild.channels.cache.has(mappedChannel) ? mappedChannel : null
    }, "VEXEN Control · restauración de widget").then(() => {
      (report.restored as string[]).push("widget");
    }).catch(() => {
      (report.skipped as string[]).push("widget:not-supported-or-insufficient-permissions");
    });
  }
}

async function restoreFutureScheduledEvents(
  guild: Guild,
  snapshot: any,
  channelMap: Map<string, string>,
  report: Record<string, unknown>
) {
  const events = Array.isArray(snapshot.scheduledEvents) ? snapshot.scheduledEvents : [];
  const existing = await guild.scheduledEvents.fetch().catch(() => null);
  const now = Date.now();
  let restored = 0;

  for (const eventData of events) {
    const startMs = Date.parse(String(eventData.scheduledStartAt ?? ""));
    if (!Number.isFinite(startMs) || startMs <= now + 60_000) {
      (report.skipped as string[]).push(`scheduled-event-past:${eventData.name ?? eventData.id}`);
      continue;
    }

    const alreadyExists = existing?.some((event: any) =>
      String(event.id) === String(eventData.id) ||
      (event.name === eventData.name && Math.abs((event.scheduledStartTimestamp ?? 0) - startMs) < 60_000)
    );
    if (alreadyExists) continue;

    const channel = eventData.channelId
      ? channelMap.get(String(eventData.channelId)) ?? String(eventData.channelId)
      : undefined;
    const image = await fetchAssetBuffer(eventData.imageUrl);
    const createOptions: any = {
      name: String(eventData.name ?? "Evento VEXEN").slice(0, 100),
      description: eventData.description ?? undefined,
      privacyLevel: eventData.privacyLevel,
      entityType: eventData.entityType,
      scheduledStartTime: new Date(startMs),
      reason: "VEXEN Control · restauración de evento programado"
    };
    if (eventData.scheduledEndAt) createOptions.scheduledEndTime = new Date(eventData.scheduledEndAt);
    if (channel && guild.channels.cache.has(channel)) createOptions.channel = channel;
    if (eventData.entityMetadata) createOptions.entityMetadata = eventData.entityMetadata;
    if (eventData.recurrenceRule) createOptions.recurrenceRule = eventData.recurrenceRule;
    if (image) createOptions.image = image;

    const created = await guild.scheduledEvents.create(createOptions).catch(() => null);
    if (created) restored += 1;
    else (report.skipped as string[]).push(`scheduled-event-create-failed:${eventData.name ?? eventData.id}`);
  }

  if (restored > 0) (report.restored as string[]).push(`events:${restored}`);
}

async function restoreTemplate(guild: Guild, payload: Record<string, any>) {
  const templateId = String(payload.templateId ?? "");
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const result = await database.query<{ snapshot: any }>(
    `SELECT snapshot FROM ${schema}.server_templates WHERE guild_id = $1 AND id = $2 LIMIT 1`,
    [guild.id, templateId]
  );
  const snapshot = result.rows[0]?.snapshot;
  if (!snapshot) throw new Error("La plantilla ya no existe.");

  const sections = payload.sections ?? {};
  const mode = payload.mode === "exact" ? "exact" : "merge";
  const roleMap = new Map<string, string>();
  const channelMap = new Map<string, string>();
  let emojiMap = new Map<string, string>();
  const report: Record<string, unknown> = { mode, restored: [] as string[], skipped: [] as string[] };

  roleMap.set(guild.id, guild.id);

  if (sections.guild !== false && snapshot.guild) {
    const guildEdit: any = {};
    for (const key of [
      "name", "description", "verificationLevel", "defaultMessageNotifications",
      "explicitContentFilter", "afkTimeout", "preferredLocale", "premiumProgressBarEnabled"
    ]) {
      if (snapshot.guild[key] !== undefined) guildEdit[key] = snapshot.guild[key];
    }
    const icon = await fetchAssetBuffer(snapshot.guild.iconUrl);
    const banner = await fetchAssetBuffer(snapshot.guild.bannerUrl);
    const splash = await fetchAssetBuffer(snapshot.guild.splashUrl);
    const discoverySplash = await fetchAssetBuffer(snapshot.guild.discoverySplashUrl);
    if (icon) guildEdit.icon = icon;
    if (banner) guildEdit.banner = banner;
    if (splash) guildEdit.splash = splash;
    if (discoverySplash) guildEdit.discoverySplash = discoverySplash;
    if (snapshot.guild.systemChannelFlags !== undefined) guildEdit.systemChannelFlags = BigInt(String(snapshot.guild.systemChannelFlags));
    await guild.edit({ ...guildEdit, reason: "VEXEN Control · restauración de plantilla" } as any).catch(() => undefined);
    (report.restored as string[]).push("guild");
  }

  const snapshotRoles = Array.isArray(snapshot.roles) ? snapshot.roles : [];
  if (sections.roles !== false) {
    const wantedRoleIds = new Set<string>();

    for (const roleData of [...snapshotRoles].sort((a: any, b: any) => Number(a.position) - Number(b.position))) {
      const oldId = String(roleData.id);
      if (oldId === guild.id) continue;
      if (roleData.managed) {
        (report.skipped as string[]).push(`managed-role:${roleData.name}`);
        continue;
      }

      let role: any = guild.roles.cache.get(oldId);
      const roleIcon = await fetchAssetBuffer(roleData.iconUrl);
      const roleVisual: any = roleIcon
        ? { icon: roleIcon }
        : roleData.unicodeEmoji
          ? { unicodeEmoji: roleData.unicodeEmoji }
          : {};

      if (!role) {
        role = await guild.roles.create({
          name: roleData.name,
          colors: roleColorsFromSnapshot(guild, roleData),
          hoist: Boolean(roleData.hoist),
          mentionable: Boolean(roleData.mentionable),
          permissions: BigInt(String(roleData.permissions ?? "0")),
          ...roleVisual,
          reason: "VEXEN Control · restauración de plantilla"
        } as any);
      } else if (role.editable) {
        await role.edit({
          name: roleData.name,
          colors: roleColorsFromSnapshot(guild, roleData),
          hoist: Boolean(roleData.hoist),
          mentionable: Boolean(roleData.mentionable),
          permissions: BigInt(String(roleData.permissions ?? "0")),
          ...roleVisual,
          reason: "VEXEN Control · restauración de plantilla"
        } as any).catch(async () => {
          await role.edit({
            name: roleData.name,
            color: Number(roleData.color ?? 0),
            hoist: Boolean(roleData.hoist),
            mentionable: Boolean(roleData.mentionable),
            permissions: BigInt(String(roleData.permissions ?? "0")),
            reason: "VEXEN Control · restauración de plantilla"
          } as any);
        });
      }

      roleMap.set(oldId, role.id);
      wantedRoleIds.add(role.id);
      if (role.editable && Number.isFinite(Number(roleData.position))) {
        await role.setPosition(Number(roleData.position)).catch(() => undefined);
      }
    }

    if (mode === "exact") {
      for (const role of guild.roles.cache.values()) {
        if (role.id === guild.id || role.managed || !role.editable) continue;
        if (!wantedRoleIds.has(role.id) && !snapshotRoles.some((item: any) => String(item.id) === role.id)) {
          await role.delete("VEXEN Control · restauración exacta").catch(() => undefined);
        }
      }
    }

    (report.restored as string[]).push("roles");
  }

  const snapshotChannels = Array.isArray(snapshot.channels) ? snapshot.channels : [];
  if (sections.channels !== false) {
    const categories = snapshotChannels.filter((item: any) => Number(item.type) === ChannelType.GuildCategory);
    const otherChannels = snapshotChannels.filter((item: any) => Number(item.type) !== ChannelType.GuildCategory);
    const wantedChannelIds = new Set<string>();

    for (const channelData of [...categories, ...otherChannels]) {
      const oldId = String(channelData.id);
      let channel: any = guild.channels.cache.get(oldId);
      const parent = channelData.parentId ? channelMap.get(String(channelData.parentId)) ?? String(channelData.parentId) : undefined;

      if (!channel) {
        const createOptions: any = {
          name: channelData.name,
          type: Number(channelData.type),
          parent,
          position: Number(channelData.position ?? 0)
        };
        if (channelData.topic != null) createOptions.topic = channelData.topic;
        if (typeof channelData.nsfw === "boolean") createOptions.nsfw = channelData.nsfw;
        if (Number.isFinite(Number(channelData.rateLimitPerUser))) createOptions.rateLimitPerUser = Number(channelData.rateLimitPerUser);
        if (Number.isFinite(Number(channelData.bitrate))) createOptions.bitrate = Number(channelData.bitrate);
        if (Number.isFinite(Number(channelData.userLimit))) createOptions.userLimit = Number(channelData.userLimit);
        if (channelData.defaultAutoArchiveDuration != null) createOptions.defaultAutoArchiveDuration = channelData.defaultAutoArchiveDuration;
        if (channelData.defaultThreadRateLimitPerUser != null) createOptions.defaultThreadRateLimitPerUser = channelData.defaultThreadRateLimitPerUser;
        if (channelData.defaultForumLayout != null) createOptions.defaultForumLayout = channelData.defaultForumLayout;
        if (channelData.defaultSortOrder != null) createOptions.defaultSortOrder = channelData.defaultSortOrder;
        if (Array.isArray(channelData.availableTags) && channelData.availableTags.length > 0) {
          createOptions.availableTags = channelData.availableTags.map((tag: any) => ({
            name: tag.name,
            moderated: Boolean(tag.moderated),
            emoji: tag.emojiId ? { id: tag.emojiId } : tag.emojiName ? { name: tag.emojiName } : undefined
          }));
        }
        channel = await guild.channels.create(createOptions);
      } else if (typeof channel.edit === "function") {
        const editOptions: any = { name: channelData.name };
        if (channelData.topic != null && "topic" in channel) editOptions.topic = channelData.topic;
        if (typeof channelData.nsfw === "boolean" && "nsfw" in channel) editOptions.nsfw = channelData.nsfw;
        if (Number.isFinite(Number(channelData.rateLimitPerUser)) && "rateLimitPerUser" in channel) editOptions.rateLimitPerUser = Number(channelData.rateLimitPerUser);
        if (channelData.defaultAutoArchiveDuration != null && "defaultAutoArchiveDuration" in channel) editOptions.defaultAutoArchiveDuration = channelData.defaultAutoArchiveDuration;
        if (channelData.defaultThreadRateLimitPerUser != null && "defaultThreadRateLimitPerUser" in channel) editOptions.defaultThreadRateLimitPerUser = channelData.defaultThreadRateLimitPerUser;
        if (channelData.defaultForumLayout != null && "defaultForumLayout" in channel) editOptions.defaultForumLayout = channelData.defaultForumLayout;
        if (channelData.defaultSortOrder != null && "defaultSortOrder" in channel) editOptions.defaultSortOrder = channelData.defaultSortOrder;
        if (Array.isArray(channelData.availableTags) && "availableTags" in channel) {
          editOptions.availableTags = channelData.availableTags.map((tag: any) => ({
            name: tag.name,
            moderated: Boolean(tag.moderated),
            emoji: tag.emojiId ? { id: tag.emojiId } : tag.emojiName ? { name: tag.emojiName } : undefined
          }));
        }
        await channel.edit(editOptions).catch(() => undefined);
        if (parent !== undefined && typeof channel.setParent === "function") await channel.setParent(parent, { lockPermissions: false }).catch(() => undefined);
        if (Number.isFinite(Number(channelData.position)) && typeof channel.setPosition === "function") await channel.setPosition(Number(channelData.position)).catch(() => undefined);
      }

      channelMap.set(oldId, channel.id);
      wantedChannelIds.add(channel.id);
    }

    if (mode === "exact") {
      const snapshotExistingIds = new Set(snapshotChannels.map((item: any) => String(item.id)));
      const candidates = [...guild.channels.cache.values()]
        .filter((channel) => !wantedChannelIds.has(channel.id) && !snapshotExistingIds.has(channel.id))
        .sort((a, b) => (a.type === ChannelType.GuildCategory ? 1 : 0) - (b.type === ChannelType.GuildCategory ? 1 : 0));
      for (const channel of candidates) await channel.delete("VEXEN Control · restauración exacta").catch(() => undefined);
    }

    (report.restored as string[]).push("channels");
  }

  if (sections.guild !== false && snapshot.guild) {
    const guildChannelEdit: any = { reason: "VEXEN Control · restauración de canales del servidor" };
    const mappedFields: Array<[string, string]> = [
      ["afkChannelId", "afkChannel"],
      ["systemChannelId", "systemChannel"],
      ["rulesChannelId", "rulesChannel"],
      ["publicUpdatesChannelId", "publicUpdatesChannel"],
      ["safetyAlertsChannelId", "safetyAlertsChannel"]
    ];
    for (const [snapshotKey, editKey] of mappedFields) {
      if (snapshot.guild[snapshotKey] === undefined) continue;
      const originalId = snapshot.guild[snapshotKey];
      if (!originalId) guildChannelEdit[editKey] = null;
      else {
        const mapped = channelMap.get(String(originalId)) ?? String(originalId);
        if (guild.channels.cache.has(mapped)) guildChannelEdit[editKey] = mapped;
      }
    }
    if (Object.keys(guildChannelEdit).length > 1) await guild.edit(guildChannelEdit).catch(() => undefined);
  }

  if (sections.permissions !== false) {
    for (const channelData of snapshotChannels) {
      const channelId = channelMap.get(String(channelData.id)) ?? String(channelData.id);
      const channel: any = guild.channels.cache.get(channelId);
      if (!channel?.permissionOverwrites || !Array.isArray(channelData.permissionOverwrites)) continue;

      const overwrites = channelData.permissionOverwrites
        .map((overwrite: any) => {
          const isRole = Number(overwrite.type) === OverwriteType.Role;
          const mappedId = isRole
            ? roleMap.get(String(overwrite.id)) ?? String(overwrite.id)
            : String(overwrite.id);
          return {
            id: mappedId,
            type: isRole ? OverwriteType.Role : OverwriteType.Member,
            allow: BigInt(String(overwrite.allow ?? "0")),
            deny: BigInt(String(overwrite.deny ?? "0"))
          };
        })
        .filter((overwrite: any) => overwrite.type === OverwriteType.Member || guild.roles.cache.has(overwrite.id));

      await channel.permissionOverwrites.set(overwrites, "VEXEN Control · restauración de permisos").catch(() => undefined);
    }
    (report.restored as string[]).push("permissions");
  }

  if (sections.automod !== false && Array.isArray(snapshot.autoModerationRules)) {
    const existing = await guild.autoModerationRules.fetch().catch(() => null);
    if (mode === "exact" && existing) {
      for (const rule of existing.values()) await rule.delete("VEXEN Control · restauración exacta").catch(() => undefined);
    }
    for (const ruleData of snapshot.autoModerationRules) {
      await guild.autoModerationRules.create({
        name: ruleData.name,
        eventType: ruleData.eventType,
        triggerType: ruleData.triggerType,
        triggerMetadata: ruleData.triggerMetadata,
        actions: ruleData.actions,
        enabled: Boolean(ruleData.enabled),
        exemptRoles: (ruleData.exemptRoleIds ?? []).map((id: string) => roleMap.get(String(id)) ?? String(id)),
        exemptChannels: (ruleData.exemptChannelIds ?? []).map((id: string) => channelMap.get(String(id)) ?? String(id)),
        reason: "VEXEN Control · restauración AutoMod"
      } as any).catch(() => undefined);
    }
    (report.restored as string[]).push("automod");
  }

  if (sections.expressions !== false) {
    emojiMap = await restoreExpressions(guild, snapshot, mode, roleMap, report);
  }

  if (sections.guild !== false) {
    await restoreCommunityFeatures(guild, snapshot, channelMap, roleMap, emojiMap, report);
  }

  if (sections.events !== false) {
    await restoreFutureScheduledEvents(guild, snapshot, channelMap, report);
  }

  if (Array.isArray(snapshot.integrations) && snapshot.integrations.length > 0) {
    (report.skipped as string[]).push("integrations:metadata-only; Discord/integration providers manage credentials and ownership");
  }
  if (Array.isArray(snapshot.webhooks) && snapshot.webhooks.length > 0) {
    (report.skipped as string[]).push("webhooks:metadata-only; tokens are intentionally never captured");
  }

  return report;
}

async function executeAdminAction(guild: Guild, action: AdminActionRow) {
  switch (action.action_type) {
    case "update_guild": return executeUpdateGuild(guild, action.payload);
    case "create_category": return executeCreateCategory(guild, action.payload);
    case "create_channel": return executeCreateChannel(guild, action.payload);
    case "create_category_and_channel": return executeCreateCategoryAndChannel(guild, action.payload);
    case "create_category_and_move_channels": return executeCreateCategoryAndMoveChannels(guild, action.payload);
    case "update_channels": return executeUpdateChannels(guild, action.payload);
    case "delete_channels": return executeDeleteChannels(guild, action.payload);
    case "set_channel_overwrites": return executeSetChannelOverwrites(guild, action.payload);
    case "create_role": return executeCreateRole(guild, action.payload);
    case "update_roles": return executeUpdateRoles(guild, action.payload);
    case "delete_roles": return executeDeleteRoles(guild, action.payload);
    case "restore_template": return restoreTemplate(guild, action.payload);
    default: throw new Error(`Acción administrativa no compatible: ${action.action_type}`);
  }
}

export function startServerAdministrationModule(client: Client, options: WorkerOptions): () => void {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const actionIntervalMs = Math.max(1500, options.intervalMs ?? 2500);
  const syncIntervalMs = Math.max(15_000, options.syncIntervalMs ?? 60_000);
  let actionRunning = false;
  let syncRunning = false;

  const sync = async () => {
    if (syncRunning || !options.mainGuildId || !client.isReady()) return;
    syncRunning = true;
    try {
      const guild = client.guilds.cache.get(options.mainGuildId) ?? await client.guilds.fetch(options.mainGuildId);
      await persistAdministrativeState(guild);
    } catch (error) {
      console.error("[VEXEN ADMIN] No se pudo sincronizar el estado administrativo:", error);
    } finally {
      syncRunning = false;
    }
  };

  const tick = async () => {
    if (actionRunning || !options.mainGuildId || !client.isReady()) return;
    actionRunning = true;
    try {
      const result = await database.query<AdminActionRow>(
        `
          SELECT id::TEXT, guild_id::TEXT, actor_id::TEXT, action_type, payload,
                 snapshot_id::TEXT
          FROM ${schema}.server_admin_actions
          WHERE guild_id = $1 AND status = 'pending'
          ORDER BY created_at ASC
          LIMIT 10
        `,
        [options.mainGuildId]
      );

      for (const action of result.rows) {
        const claimed = await database.query(
          `
            UPDATE ${schema}.server_admin_actions
            SET status = 'processing', started_at = NOW(), updated_at = NOW()
            WHERE id = $1 AND status = 'pending'
          `,
          [action.id]
        );
        if ((claimed.rowCount ?? 0) === 0) continue;

        try {
          const guild = client.guilds.cache.get(action.guild_id) ?? await client.guilds.fetch(action.guild_id);
          const actionResult = await executeAdminAction(guild, action);

          await database.query(
            `
              UPDATE ${schema}.server_admin_actions
              SET status = 'completed', result = $2::jsonb, completed_at = NOW(), updated_at = NOW()
              WHERE id = $1
            `,
            [action.id, JSON.stringify(actionResult ?? {})]
          );

          await addAuditLog({
            guildId: action.guild_id,
            actorId: action.actor_id,
            action: `server_admin_${action.action_type}_completed`,
            targetType: "server_admin_action",
            targetId: action.id,
            metadata: { result: actionResult, snapshotId: action.snapshot_id }
          });

          await persistAdministrativeState(guild);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          await database.query(
            `
              UPDATE ${schema}.server_admin_actions
              SET status = 'failed', error_message = $2, completed_at = NOW(), updated_at = NOW()
              WHERE id = $1
            `,
            [action.id, message.slice(0, 2000)]
          );
          console.error(`[VEXEN ADMIN] Acción ${action.id} falló:`, error);
        }
      }
    } catch (error) {
      console.error("[VEXEN ADMIN] Error procesando cola:", error);
    } finally {
      actionRunning = false;
    }
  };

  const actionTimer = setInterval(() => void tick(), actionIntervalMs);
  const syncTimer = setInterval(() => void sync(), syncIntervalMs);

  void sync();
  void tick();

  return () => {
    clearInterval(actionTimer);
    clearInterval(syncTimer);
  };
}
