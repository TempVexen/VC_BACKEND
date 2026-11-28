import {
  Events,
  type Client,
  type Guild,
  type GuildBan
} from "discord.js";

import {
  addControlEvent,
  getDatabasePool,
  getDatabaseSchema,
  initializeDatabase,
  isGuildWhitelisted
} from "@vexmod/database";

function schemaIdentifier(): string {
  const schema =
    getDatabaseSchema();

  return `"${schema.replaceAll('"', '""')}"`;
}

async function saveBan(
  ban: GuildBan
): Promise<void> {
  const authorized =
    await isGuildWhitelisted(
      ban.guild.id
    );

  if (!authorized) {
    return;
  }

  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const user =
    ban.user;

  await database.query(
    `
      INSERT INTO ${schema}.guild_bans (
        guild_id,
        user_id,
        username,
        display_name,
        avatar_url,
        reason,
        banned_at,
        updated_at
      )
      VALUES (
        $1,
        $2,
        $3,
        $4,
        $5,
        $6,
        NOW(),
        NOW()
      )

      ON CONFLICT (
        guild_id,
        user_id
      )
      DO UPDATE SET
        username =
          EXCLUDED.username,

        display_name =
          EXCLUDED.display_name,

        avatar_url =
          EXCLUDED.avatar_url,

        reason =
          EXCLUDED.reason,

        updated_at =
          NOW()
    `,
    [
      ban.guild.id,
      user.id,
      user.username,
      user.globalName ??
        user.username,
      user.displayAvatarURL({
        size: 128
      }),
      ban.reason ?? null
    ]
  );
}

async function removeBan(
  guildId: string,
  userId: string
): Promise<void> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  await database.query(
    `
      DELETE FROM ${schema}.guild_bans
      WHERE guild_id = $1
        AND user_id = $2
    `,
    [
      guildId,
      userId
    ]
  );
}

async function synchronizeGuildBans(
  guild: Guild
): Promise<void> {
  const authorized =
    await isGuildWhitelisted(
      guild.id
    );

  if (!authorized) {
    return;
  }

  const bans =
    await guild.bans.fetch();

  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const currentIds =
    [...bans.keys()];

  for (
    const ban
    of bans.values()
  ) {
    await saveBan(ban);
  }

  if (currentIds.length === 0) {
    await database.query(
      `
        DELETE FROM ${schema}.guild_bans
        WHERE guild_id = $1
      `,
      [guild.id]
    );
  } else {
    await database.query(
      `
        DELETE FROM ${schema}.guild_bans
        WHERE guild_id = $1
          AND NOT (
            user_id =
            ANY($2::BIGINT[])
          )
      `,
      [
        guild.id,
        currentIds
      ]
    );
  }

  console.log(
    `[VEXEN BANS] ${guild.name}: ${bans.size} baneados sincronizados.`
  );
}

export function startGuildBanSync(
  client: Client
): void {
  let started = false;

  let timer:
    NodeJS.Timeout |
    null =
    null;

  const queues =
    new Map<
      string,
      Promise<void>
    >();

  const queueSync = (
    guild: Guild
  ): Promise<void> => {
    const previous =
      queues.get(guild.id) ??
      Promise.resolve();

    const next =
      previous
        .catch(
          () => undefined
        )
        .then(
          () =>
            synchronizeGuildBans(
              guild
            )
        );

    queues.set(
      guild.id,
      next
    );

    void next.finally(
      () => {
        if (
          queues.get(
            guild.id
          ) === next
        ) {
          queues.delete(
            guild.id
          );
        }
      }
    );

    return next;
  };

  const synchronizeAll =
    async (): Promise<void> => {
      for (
        const guild
        of client.guilds.cache.values()
      ) {
        try {
          await queueSync(
            guild
          );
        } catch (error) {
          console.error(
            `[VEXEN BANS] Error sincronizando ${guild.id}:`,
            error
          );
        }
      }
    };

  const begin =
    async (): Promise<void> => {
      if (started) {
        return;
      }

      started = true;

      try {
        await initializeDatabase();

        await synchronizeAll();

        timer =
          setInterval(
            () => {
              void synchronizeAll();
            },
            5 * 60 * 1000
          );

        console.log(
          "[VEXEN BANS] Sincronización de baneados activa."
        );
      } catch (error) {
        started = false;

        console.error(
          "[VEXEN BANS] No se pudo iniciar:",
          error
        );
      }
    };

  if (client.isReady()) {
    void begin();
  } else {
    client.once(
      Events.ClientReady,
      () => {
        void begin();
      }
    );
  }

  client.on(
    Events.GuildBanAdd,
    (ban) => {
      if (!started) {
        return;
      }

      void saveBan(
        ban
      ).then(() => addControlEvent({ guildId: ban.guild.id, topic: "discord", entityId: ban.user.id, eventType: "ban_added", payload: { userId: ban.user.id, username: ban.user.username, reason: ban.reason ?? null } })).catch(
        (error) => {
          console.error(
            "[VEXEN BANS] No se pudo registrar el ban:",
            error
          );
        }
      );
    }
  );

  client.on(
    Events.GuildBanRemove,
    (ban) => {
      if (!started) {
        return;
      }

      void removeBan(
        ban.guild.id,
        ban.user.id
      ).then(() => addControlEvent({ guildId: ban.guild.id, topic: "discord", entityId: ban.user.id, eventType: "ban_removed", payload: { userId: ban.user.id, username: ban.user.username } })).catch(
        (error) => {
          console.error(
            "[VEXEN BANS] No se pudo retirar el ban:",
            error
          );
        }
      );
    }
  );

  const stop = (): void => {
    if (timer) {
      clearInterval(
        timer
      );

      timer = null;
    }
  };

  process.once(
    "SIGINT",
    stop
  );

  process.once(
    "SIGTERM",
    stop
  );
}
