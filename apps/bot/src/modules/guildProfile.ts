import {
  ChannelType,
  Events,
  type Client,
  type Guild,
  type GuildMember,
  type GuildBasedChannel,
  type Role
} from "discord.js";

import {
  addControlEvent,
  getDatabasePool,
  getDatabaseSchema,
  initializeDatabase,
  isGuildWhitelisted
} from "@vexmod/database";

function schemaIdentifier(): string {
  const schema = getDatabaseSchema();

  return `"${schema.replaceAll('"', '""')}"`;
}

async function synchronizeGuild(
  guild: Guild
): Promise<void> {
  const authorized =
    await isGuildWhitelisted(guild.id);

  if (!authorized) {
    return;
  }

  let botCount = 0;

  try {
    const members =
      await guild.members.fetch();

    botCount =
      members.filter(
        (member) => member.user.bot
      ).size;
  } catch {
    botCount =
      guild.members.cache.filter(
        (member) => member.user.bot
      ).size;
  }

  const memberCount =
    guild.memberCount;

  const humanCount =
    Math.max(
      0,
      memberCount - botCount
    );

  const channels =
    guild.channels.cache;

  const textChannelCount =
    channels.filter(
      (channel) =>
        channel.type ===
          ChannelType.GuildText ||
        channel.type ===
          ChannelType.GuildAnnouncement ||
        channel.type ===
          ChannelType.GuildForum
    ).size;

  const voiceChannelCount =
    channels.filter(
      (channel) =>
        channel.type ===
          ChannelType.GuildVoice ||
        channel.type ===
          ChannelType.GuildStageVoice
    ).size;

  const categoryCount =
    channels.filter(
      (channel) =>
        channel.type ===
        ChannelType.GuildCategory
    ).size;

  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  await database.query(
    `
      INSERT INTO ${schema}.guild_profiles (
        guild_id,
        name,
        icon_url,
        owner_id,
        member_count,
        human_count,
        bot_count,
        role_count,
        channel_count,
        text_channel_count,
        voice_channel_count,
        category_count,
        boost_count,
        boost_tier,
        discord_created_at,
        updated_at
      )
      VALUES (
        $1,
        $2,
        $3,
        $4,
        $5,
        $6,
        $7,
        $8,
        $9,
        $10,
        $11,
        $12,
        $13,
        $14,
        $15,
        NOW()
      )

      ON CONFLICT (guild_id)

      DO UPDATE SET
        name = EXCLUDED.name,
        icon_url = EXCLUDED.icon_url,
        owner_id = EXCLUDED.owner_id,
        member_count = EXCLUDED.member_count,
        human_count = EXCLUDED.human_count,
        bot_count = EXCLUDED.bot_count,
        role_count = EXCLUDED.role_count,
        channel_count = EXCLUDED.channel_count,
        text_channel_count = EXCLUDED.text_channel_count,
        voice_channel_count = EXCLUDED.voice_channel_count,
        category_count = EXCLUDED.category_count,
        boost_count = EXCLUDED.boost_count,
        boost_tier = EXCLUDED.boost_tier,
        discord_created_at =
          EXCLUDED.discord_created_at,
        updated_at = NOW()
    `,
    [
      guild.id,
      guild.name,
      guild.iconURL({
        size: 256
      }),
      guild.ownerId,
      memberCount,
      humanCount,
      botCount,
      guild.roles.cache.size,
      channels.size,
      textChannelCount,
      voiceChannelCount,
      categoryCount,
      guild.premiumSubscriptionCount ?? 0,
      guild.premiumTier,
      guild.createdAt
    ]
  );

  await database.query(
    `
      DELETE FROM ${schema}.guild_roles
      WHERE guild_id = $1
    `,
    [guild.id]
  );

  const roles = [
    ...guild.roles.cache.values()
  ];

  for (const role of roles) {
    await database.query(
      `
        INSERT INTO ${schema}.guild_roles (
          guild_id,
          role_id,
          name,
          color,
          position,
          managed,
          mentionable,
          hoist,
          updated_at
        )
        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8,
          NOW()
        )

        ON CONFLICT (
          guild_id,
          role_id
        )

        DO UPDATE SET
          name = EXCLUDED.name,
          color = EXCLUDED.color,
          position = EXCLUDED.position,
          managed = EXCLUDED.managed,
          mentionable = EXCLUDED.mentionable,
          hoist = EXCLUDED.hoist,
          updated_at = NOW()
      `,
      [
        guild.id,
        role.id,
        role.name,
        role.color,
        role.position,
        role.managed,
        role.mentionable,
        role.hoist
      ]
    );
  }

  await database.query(
    `
      DELETE FROM ${schema}.guild_channels
      WHERE guild_id = $1
    `,
    [guild.id]
  );

  const guildChannels = [
    ...guild.channels.cache.values()
  ];

  for (const channel of guildChannels) {
    await database.query(
      `
        INSERT INTO ${schema}.guild_channels (
          guild_id,
          channel_id,
          name,
          channel_type,
          position,
          parent_id,
          nsfw,
          updated_at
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

        ON CONFLICT (
          guild_id,
          channel_id
        )

        DO UPDATE SET
          name = EXCLUDED.name,
          channel_type = EXCLUDED.channel_type,
          position = EXCLUDED.position,
          parent_id = EXCLUDED.parent_id,
          nsfw = EXCLUDED.nsfw,
          updated_at = NOW()
      `,
      [
        guild.id,
        channel.id,
        channel.name,
        channel.type,
        "position" in channel
          ? channel.position
          : 0,
        channel.parentId,
        "nsfw" in channel
          ? Boolean(channel.nsfw)
          : false
      ]
    );
  }

  await database.query(
    `
      DELETE FROM ${schema}.guild_members
      WHERE guild_id = $1
    `,
    [guild.id]
  );

  const guildMembers = [
    ...guild.members.cache.values()
  ];

  for (const member of guildMembers) {
    const roleIds =
      member.roles.cache
        .filter(
          (role) =>
            role.id !== guild.id
        )
        .map((role) => role.id);

    await database.query(
      `
        INSERT INTO ${schema}.guild_members (
          guild_id,
          user_id,
          username,
          display_name,
          avatar_url,
          bot,
          joined_at,
          discord_created_at,
          role_ids,
          updated_at
        )
        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8,
          $9::BIGINT[],
          NOW()
        )
        ON CONFLICT (guild_id, user_id)
        DO UPDATE SET
          username = EXCLUDED.username,
          display_name = EXCLUDED.display_name,
          avatar_url = EXCLUDED.avatar_url,
          bot = EXCLUDED.bot,
          joined_at = EXCLUDED.joined_at,
          discord_created_at = EXCLUDED.discord_created_at,
          role_ids = EXCLUDED.role_ids,
          updated_at = NOW()
      `,
      [
        guild.id,
        member.id,
        member.user.username,
        member.displayName,
        member.user.displayAvatarURL({
          extension: "png",
          size: 256
        }),
        member.user.bot,
        member.joinedAt,
        member.user.createdAt,
        roleIds
      ]
    );
  }

  console.log(
    `[VEXEN SERVER] Información sincronizada: ${guild.name} — ${memberCount} miembros — ${roles.length} roles — ${guildChannels.length} canales.`
  );
}

async function upsertMemberRealtime(member: GuildMember): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const roleIds = member.roles.cache.filter((role) => role.id !== member.guild.id).map((role) => role.id);
  await database.query(
    `
      INSERT INTO ${schema}.guild_members (
        guild_id,user_id,username,display_name,avatar_url,bot,joined_at,
        discord_created_at,role_ids,updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::BIGINT[],NOW())
      ON CONFLICT (guild_id,user_id) DO UPDATE SET
        username=EXCLUDED.username,display_name=EXCLUDED.display_name,
        avatar_url=EXCLUDED.avatar_url,bot=EXCLUDED.bot,joined_at=EXCLUDED.joined_at,
        discord_created_at=EXCLUDED.discord_created_at,role_ids=EXCLUDED.role_ids,updated_at=NOW()
    `,
    [member.guild.id,member.id,member.user.username,member.displayName,member.user.displayAvatarURL({extension:"png",size:256}),member.user.bot,member.joinedAt,member.user.createdAt,roleIds]
  );
}

async function deleteMemberRealtime(guildId: string, userId: string): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  await database.query(`DELETE FROM ${schema}.guild_members WHERE guild_id=$1 AND user_id=$2`, [guildId,userId]);
}

async function upsertChannelRealtime(channel: GuildBasedChannel): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  await database.query(
    `
      INSERT INTO ${schema}.guild_channels (guild_id,channel_id,name,channel_type,position,parent_id,nsfw,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
      ON CONFLICT (guild_id,channel_id) DO UPDATE SET
        name=EXCLUDED.name,channel_type=EXCLUDED.channel_type,position=EXCLUDED.position,
        parent_id=EXCLUDED.parent_id,nsfw=EXCLUDED.nsfw,updated_at=NOW()
    `,
    [channel.guild.id,channel.id,channel.name,channel.type,"position" in channel ? channel.position : 0,channel.parentId,"nsfw" in channel ? Boolean(channel.nsfw) : false]
  );
}

async function deleteChannelRealtime(guildId: string, channelId: string): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  await database.query(`DELETE FROM ${schema}.guild_channels WHERE guild_id=$1 AND channel_id=$2`, [guildId,channelId]);
}

async function upsertRoleRealtime(role: Role): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  await database.query(
    `
      INSERT INTO ${schema}.guild_roles (guild_id,role_id,name,color,position,managed,mentionable,hoist,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())
      ON CONFLICT (guild_id,role_id) DO UPDATE SET
        name=EXCLUDED.name,color=EXCLUDED.color,position=EXCLUDED.position,
        managed=EXCLUDED.managed,mentionable=EXCLUDED.mentionable,hoist=EXCLUDED.hoist,updated_at=NOW()
    `,
    [role.guild.id,role.id,role.name,role.color,role.position,role.managed,role.mentionable,role.hoist]
  );
}

async function deleteRoleRealtime(guildId: string, roleId: string): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  await database.query(`DELETE FROM ${schema}.guild_roles WHERE guild_id=$1 AND role_id=$2`, [guildId,roleId]);
}

async function emitDiscordRealtime(guildId: string, entityId: string, eventType: string, payload: Record<string, unknown>): Promise<void> {
  await addControlEvent({ guildId, topic:"discord", entityId, eventType, payload });
}

export function startGuildProfileSync(
  client: Client
): void {
  let timer: NodeJS.Timeout | null = null;
  let started = false;
  const synchronizationQueues = new Map<string, Promise<void>>();

  const queueGuildSync = (guild: Guild): Promise<void> => {
    const previous = synchronizationQueues.get(guild.id) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => synchronizeGuild(guild));
    synchronizationQueues.set(guild.id,next);
    void next.finally(() => {
      if (synchronizationQueues.get(guild.id) === next) synchronizationQueues.delete(guild.id);
    });
    return next;
  };

  const synchronizeAll = async (): Promise<void> => {
    for (const guild of client.guilds.cache.values()) {
      try {
        await queueGuildSync(guild);
      } catch (error) {
        console.error(`[VEXEN SERVER] Error reconciliando ${guild.id}:`,error);
      }
    }
  };

  const begin = async (): Promise<void> => {
    if (started) return;
    started = true;
    try {
      await initializeDatabase();
      await synchronizeAll();
      timer = setInterval(() => { void synchronizeAll(); }, 5 * 60 * 1000);
      console.log("[VEXEN SERVER] Live-sync incremental activo; reconciliación completa cada 5 minutos.");
    } catch (error) {
      started=false;
      console.error("[VEXEN SERVER] No se pudo iniciar la sincronización:",error);
    }
  };

  if (client.isReady()) void begin();
  else client.once(Events.ClientReady,()=>{void begin();});

  client.on(Events.GuildMemberAdd,(member)=>{
    if (!started) return;
    void upsertMemberRealtime(member)
      .then(()=>emitDiscordRealtime(member.guild.id,member.id,"member_created",{userId:member.id,username:member.user.username,displayName:member.displayName,roleIds:[...member.roles.cache.keys()]}))
      .catch((error)=>console.error("[VEXEN LIVE] member add:",error));
  });
  client.on(Events.GuildMemberRemove,(member)=>{
    if (!started) return;
    void deleteMemberRealtime(member.guild.id,member.id)
      .then(()=>emitDiscordRealtime(member.guild.id,member.id,"member_deleted",{userId:member.id}))
      .catch((error)=>console.error("[VEXEN LIVE] member remove:",error));
  });
  client.on(Events.GuildMemberUpdate,(_oldMember,newMember)=>{
    if (!started) return;
    void upsertMemberRealtime(newMember)
      .then(()=>emitDiscordRealtime(newMember.guild.id,newMember.id,"member_updated",{userId:newMember.id,username:newMember.user.username,displayName:newMember.displayName,roleIds:[...newMember.roles.cache.keys()]}))
      .catch((error)=>console.error("[VEXEN LIVE] member update:",error));
  });

  client.on(Events.ChannelCreate,(channel)=>{
    if (!started || !channel.guild) return;
    void upsertChannelRealtime(channel)
      .then(()=>emitDiscordRealtime(channel.guild.id,channel.id,"channel_created",{channelId:channel.id,name:channel.name,type:channel.type,parentId:channel.parentId}))
      .catch((error)=>console.error("[VEXEN LIVE] channel create:",error));
  });
  client.on(Events.ChannelUpdate,(_oldChannel,newChannel)=>{
    if (!started || !("guild" in newChannel)) return;
    void upsertChannelRealtime(newChannel)
      .then(()=>emitDiscordRealtime(newChannel.guild.id,newChannel.id,"channel_updated",{channelId:newChannel.id,name:newChannel.name,type:newChannel.type,parentId:newChannel.parentId}))
      .catch((error)=>console.error("[VEXEN LIVE] channel update:",error));
  });
  client.on(Events.ChannelDelete,(channel)=>{
    if (!started || !("guild" in channel)) return;
    void deleteChannelRealtime(channel.guild.id,channel.id)
      .then(()=>emitDiscordRealtime(channel.guild.id,channel.id,"channel_deleted",{channelId:channel.id}))
      .catch((error)=>console.error("[VEXEN LIVE] channel delete:",error));
  });

  client.on(Events.GuildRoleCreate,(role)=>{
    if (!started) return;
    void upsertRoleRealtime(role)
      .then(()=>emitDiscordRealtime(role.guild.id,role.id,"role_created",{roleId:role.id,name:role.name,position:role.position}))
      .catch((error)=>console.error("[VEXEN LIVE] role create:",error));
  });
  client.on(Events.GuildRoleUpdate,(_oldRole,newRole)=>{
    if (!started) return;
    void upsertRoleRealtime(newRole)
      .then(()=>emitDiscordRealtime(newRole.guild.id,newRole.id,"role_updated",{roleId:newRole.id,name:newRole.name,position:newRole.position}))
      .catch((error)=>console.error("[VEXEN LIVE] role update:",error));
  });
  client.on(Events.GuildRoleDelete,(role)=>{
    if (!started) return;
    void deleteRoleRealtime(role.guild.id,role.id)
      .then(()=>emitDiscordRealtime(role.guild.id,role.id,"role_deleted",{roleId:role.id}))
      .catch((error)=>console.error("[VEXEN LIVE] role delete:",error));
  });

  const stop=()=>{if(timer){clearInterval(timer);timer=null;}};
  process.once("SIGINT",stop);
  process.once("SIGTERM",stop);
}
