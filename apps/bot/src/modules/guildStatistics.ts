import {
  Events,
  type Client,
  type Guild,
  type GuildMember,
  type PartialGuildMember
} from "discord.js";

import {
  addAuditLog,
  getDatabasePool,
  getDatabaseSchema,
  initializeDatabase,
  isGuildWhitelisted
} from "@vexmod/database";

type GuildStatisticsOptions = {
  mainGuildId: string | null;
  intervalMs?: number;
};

function schemaIdentifier(): string {
  const schema = getDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

async function saveGuildSnapshot(
  guild: Guild
): Promise<void> {
  const authorized = await isGuildWhitelisted(guild.id);

  if (!authorized) {
    return;
  }

  const database = getDatabasePool();
  const schema = schemaIdentifier();

  let botCount = 0;

  try {
    const members = await guild.members.fetch();

    botCount = members.filter(
      (member) => member.user.bot
    ).size;
  } catch {
    botCount = guild.members.cache.filter(
      (member) => member.user.bot
    ).size;
  }

  const memberCount = guild.memberCount;
  const humanCount = Math.max(0, memberCount - botCount);

  await database.query(
    `
      INSERT INTO ${schema}.guild_statistics (
        guild_id,
        member_count,
        bot_count,
        human_count,
        recorded_at
      )
      VALUES ($1, $2, $3, $4, NOW())
    `,
    [
      guild.id,
      memberCount,
      botCount,
      humanCount
    ]
  );

  console.log(
    `[VEXEN STATS] Registro guardado: ${guild.name} — ${memberCount} miembros.`
  );
}

async function saveMemberEvent(
  member: GuildMember | PartialGuildMember,
  eventType: "join" | "leave"
): Promise<void> {
  const authorized = await isGuildWhitelisted(
    member.guild.id
  );

  if (!authorized) {
    return;
  }

  const database = getDatabasePool();
  const schema = schemaIdentifier();

  const username =
    "user" in member && member.user
      ? member.user.tag
      : null;

  const isBot =
    "user" in member && member.user
      ? member.user.bot
      : false;

  await database.query(
    `
      INSERT INTO ${schema}.member_events (
        guild_id,
        user_id,
        event_type,
        is_bot,
        username,
        created_at
      )
      VALUES ($1, $2, $3, $4, $5, NOW())
    `,
    [
      member.guild.id,
      member.id,
      eventType,
      isBot,
      username
    ]
  );

  await addAuditLog({
    guildId: member.guild.id,
    actorId: member.id,
    action:
      eventType === "join"
        ? "member_joined"
        : "member_left",
    targetType: "member",
    targetId: member.id,
    metadata: {
      username,
      isBot
    }
  });

  console.log(
    `[VEXEN STATS] Evento registrado: ${eventType} — ${username ?? member.id}.`
  );
}

async function saveAllSnapshots(
  client: Client
): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    try {
      await saveGuildSnapshot(guild);
    } catch (error) {
      console.error(
        `[VEXEN STATS] No se pudo guardar el registro de ${guild.id}:`,
        error
      );
    }
  }
}

export function registerGuildStatisticsModule(
  client: Client,
  options: GuildStatisticsOptions
): void {
  const intervalMs =
    options.intervalMs &&
    options.intervalMs >= 60_000
      ? options.intervalMs
      : 3_600_000;

  let statisticsTimer: NodeJS.Timeout | null = null;

  client.once(Events.ClientReady, async () => {
    try {
      // Garantiza que PostgreSQL esté listo antes del primer registro.
      await initializeDatabase();

      await saveAllSnapshots(client);

      statisticsTimer = setInterval(() => {
        void saveAllSnapshots(client);
      }, intervalMs);

      console.log(
        `[VEXEN STATS] Recolección activada cada ${Math.round(intervalMs / 60_000)} minutos.`
      );
    } catch (error) {
      console.error(
        "[VEXEN STATS] No se pudo iniciar la recolección:",
        error
      );
    }
  });

  client.on(Events.GuildMemberAdd, async (member) => {
    try {
      await saveMemberEvent(member, "join");
      await saveGuildSnapshot(member.guild);
    } catch (error) {
      console.error(
        "[VEXEN STATS] Error registrando una entrada:",
        error
      );
    }
  });

  client.on(Events.GuildMemberRemove, async (member) => {
    try {
      await saveMemberEvent(member, "leave");
      await saveGuildSnapshot(member.guild);
    } catch (error) {
      console.error(
        "[VEXEN STATS] Error registrando una salida:",
        error
      );
    }
  });

  const stopTimer = (): void => {
    if (statisticsTimer) {
      clearInterval(statisticsTimer);
      statisticsTimer = null;
    }
  };

  process.once("SIGINT", stopTimer);
  process.once("SIGTERM", stopTimer);
}
