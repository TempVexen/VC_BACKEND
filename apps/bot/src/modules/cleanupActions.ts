import {
  ChannelType,
  PermissionFlagsBits,
  type Client,
  type GuildBasedChannel,
  type GuildMember,
  type Message,
  type PermissionsBitField,
  type TextBasedChannel
} from "discord.js";

type CleanupMode = "all" | "hours" | "days" | "range" | "before";
type CleanupOperation = "delete" | "preview";

type CleanupAction = {
  id: string;
  guildId: string;
  actorId: string | null;
  channelId: string;
  source: "manual" | "automatic";
  operation: CleanupOperation;
  mode: CleanupMode;
  startAt: string | null;
  endAt: string | null;
  preservePinned: boolean;
  status: string;
};

type PendingResponse = {
  success: boolean;
  data?: CleanupAction[];
};

type WorkerOptions = {
  apiBaseUrl: string;
  heartbeatSecret: string;
  mainGuildId: string | null;
  intervalMs?: number;
  scheduleIntervalMs?: number;
};

type CleanupChannel = GuildBasedChannel &
  TextBasedChannel & {
    permissionsFor(member: GuildMember): Readonly<PermissionsBitField> | null;
    bulkDelete(
      messages: Array<string>,
      filterOld?: boolean
    ): Promise<unknown>;
  };

type CleanupResult = {
  scannedCount: number;
  deletedCount: number;
};

function apiHeaders(secret: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${secret}`
  };
}

function actionUrl(apiBaseUrl: string, actionId: string, state: string): string {
  return `${apiBaseUrl}/api/bot/cleanup/actions/${actionId}/${state}`;
}

async function markProcessing(
  apiBaseUrl: string,
  secret: string,
  actionId: string
): Promise<boolean> {
  const response = await fetch(actionUrl(apiBaseUrl, actionId, "processing"), {
    method: "POST",
    headers: apiHeaders(secret),
    body: JSON.stringify({})
  });
  return response.ok;
}

async function markCompleted(
  apiBaseUrl: string,
  secret: string,
  actionId: string,
  result: CleanupResult
): Promise<void> {
  const response = await fetch(actionUrl(apiBaseUrl, actionId, "completed"), {
    method: "POST",
    headers: apiHeaders(secret),
    body: JSON.stringify(result)
  });

  if (!response.ok) {
    console.error(`[VEXEN CLEANUP] No se pudo completar la acción ${actionId}: ${response.status}`);
  }
}

async function markProgress(
  apiBaseUrl: string,
  secret: string,
  actionId: string,
  result: CleanupResult
): Promise<void> {
  await fetch(actionUrl(apiBaseUrl, actionId, "progress"), {
    method: "POST",
    headers: apiHeaders(secret),
    body: JSON.stringify(result)
  }).catch(() => undefined);
}

async function markFailed(
  apiBaseUrl: string,
  secret: string,
  actionId: string,
  error: unknown
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  const response = await fetch(actionUrl(apiBaseUrl, actionId, "failed"), {
    method: "POST",
    headers: apiHeaders(secret),
    body: JSON.stringify({ error: message })
  });

  if (!response.ok) {
    console.error(`[VEXEN CLEANUP] No se pudo marcar como fallida ${actionId}: ${response.status}`);
  }
}

async function enqueueDueSchedules(
  apiBaseUrl: string,
  secret: string,
  guildId: string
): Promise<void> {
  const url = new URL("/api/bot/cleanup/schedules/enqueue-due", apiBaseUrl);
  url.searchParams.set("guildId", guildId);

  const response = await fetch(url, {
    method: "POST",
    headers: apiHeaders(secret),
    body: JSON.stringify({})
  });

  if (!response.ok) {
    console.warn(`[VEXEN CLEANUP] No se pudieron programar limpiezas vencidas: ${response.status}`);
  }
}

async function fetchPendingActions(
  apiBaseUrl: string,
  secret: string,
  guildId: string
): Promise<CleanupAction[]> {
  const url = new URL("/api/bot/cleanup/actions/pending", apiBaseUrl);
  url.searchParams.set("guildId", guildId);

  const response = await fetch(url, {
    headers: apiHeaders(secret)
  });

  if (!response.ok) {
    throw new Error(
      `La API rechazó la consulta de limpieza: ${response.status}`
    );
  }

  const body = (await response.json()) as PendingResponse;
  return body.data ?? [];
}

function inWindow(message: Message, action: CleanupAction): boolean {
  const timestamp = message.createdTimestamp;
  const start = action.startAt ? new Date(action.startAt).getTime() : null;
  const end = action.endAt ? new Date(action.endAt).getTime() : null;

  if (start !== null && timestamp < start) return false;
  if (end !== null && timestamp > end) return false;
  return true;
}

async function resolveCleanupChannel(
  client: Client,
  action: CleanupAction
): Promise<CleanupChannel> {
  const guild = await client.guilds.fetch(action.guildId);
  const channel =
    guild.channels.cache.get(action.channelId) ??
    (await guild.channels.fetch(action.channelId));

  if (!channel) {
    throw new Error("El canal ya no existe.");
  }

  const supportedType =
    channel.type === ChannelType.GuildText ||
    channel.type === ChannelType.GuildAnnouncement ||
    channel.type === ChannelType.GuildVoice;

  if (!supportedType || !channel.isTextBased()) {
    throw new Error(
      "Este canal no dispone de un chat compatible con Limpieza."
    );
  }

  if (!("bulkDelete" in channel) || !("permissionsFor" in channel)) {
    throw new Error("Este tipo de canal no admite limpieza de mensajes.");
  }

  const botMember = guild.members.me ?? (await guild.members.fetchMe());
  const permissions = channel.permissionsFor(botMember);

  if (!permissions?.has(PermissionFlagsBits.ViewChannel)) {
    throw new Error("VEXEN no tiene permiso Ver canal.");
  }

  if (!permissions.has(PermissionFlagsBits.ReadMessageHistory)) {
    throw new Error("VEXEN no tiene permiso Leer historial de mensajes.");
  }

  if (
    action.operation === "delete" &&
    !permissions.has(PermissionFlagsBits.ManageMessages)
  ) {
    throw new Error("VEXEN no tiene permiso Gestionar mensajes.");
  }

  return channel as CleanupChannel;
}

async function deleteMessages(
  channel: CleanupChannel,
  messages: Message[]
): Promise<number> {
  if (messages.length === 0) return 0;

  const bulk = messages.filter((message) => message.bulkDeletable);
  const old = messages.filter((message) => !message.bulkDeletable);
  let deleted = 0;

  for (let index = 0; index < bulk.length; index += 100) {
    const batch = bulk.slice(index, index + 100);

    if (batch.length === 1) {
      const message = batch[0];
      if (!message) continue;

      try {
        await message.delete();
        deleted += 1;
      } catch (error) {
        console.warn(`[VEXEN CLEANUP] No se pudo eliminar ${message.id}:`, error);
      }
      continue;
    }

    try {
      await channel.bulkDelete(
        batch.map((message) => message.id),
        true
      );
      deleted += batch.length;
    } catch (error) {
      console.warn("[VEXEN CLEANUP] Bulk delete falló; se intentará individualmente.", error);

      for (const message of batch) {
        try {
          await message.delete();
          deleted += 1;
        } catch (innerError) {
          console.warn(`[VEXEN CLEANUP] No se pudo eliminar ${message.id}:`, innerError);
        }
      }
    }
  }

  for (const message of old) {
    try {
      await message.delete();
      deleted += 1;
    } catch (error) {
      console.warn(`[VEXEN CLEANUP] Mensaje antiguo ${message.id} no se pudo eliminar:`, error);
    }
  }

  return deleted;
}

async function executeCleanupAction(
  client: Client,
  action: CleanupAction,
  onProgress?: (result: CleanupResult) => Promise<void>
): Promise<CleanupResult> {
  const channel = await resolveCleanupChannel(client, action);
  let before: string | undefined;
  let scannedCount = 0;
  let deletedCount = 0;
  const startTimestamp = action.startAt ? new Date(action.startAt).getTime() : null;

  while (true) {
    const page = await channel.messages.fetch({
      limit: 100,
      before
    });

    if (page.size === 0) break;

    const pageMessages = [...page.values()];
    const eligible = pageMessages.filter((message) => {
      if (action.preservePinned && message.pinned) return false;
      return inWindow(message, action);
    });

    scannedCount += eligible.length;

    if (action.operation === "delete") {
      deletedCount += await deleteMessages(channel, eligible);
    }

    await onProgress?.({ scannedCount, deletedCount });

    const oldest = pageMessages.reduce((current, message) =>
      message.createdTimestamp < current.createdTimestamp ? message : current
    );

    before = oldest.id;

    if (
      startTimestamp !== null &&
      oldest.createdTimestamp < startTimestamp
    ) {
      break;
    }

    if (page.size < 100) break;
  }

  if (action.operation === "delete" && scannedCount > 0 && deletedCount === 0) {
    throw new Error("Se encontraron mensajes, pero Discord no permitió eliminar ninguno.");
  }

  return { scannedCount, deletedCount };
}

export function startCleanupActionWorker(
  client: Client,
  options: WorkerOptions
): () => void {
  const intervalMs = Math.max(1_500, options.intervalMs ?? 2_500);
  const scheduleIntervalMs = Math.max(15_000, options.scheduleIntervalMs ?? 30_000);

  let running = false;
  let scheduling = false;
  let lastScheduleCheck = 0;
  let consecutiveFailures = 0;
  let nextAttemptAt = 0;

  const tick = async (): Promise<void> => {
    if (
      running ||
      Date.now() < nextAttemptAt ||
      !options.mainGuildId ||
      !client.isReady()
    ) return;
    running = true;

    try {
      const now = Date.now();
      if (!scheduling && now - lastScheduleCheck >= scheduleIntervalMs) {
        scheduling = true;
        lastScheduleCheck = now;
        try {
          await enqueueDueSchedules(
            options.apiBaseUrl,
            options.heartbeatSecret,
            options.mainGuildId
          );
        } finally {
          scheduling = false;
        }
      }

      const pending = await fetchPendingActions(
        options.apiBaseUrl,
        options.heartbeatSecret,
        options.mainGuildId
      );

      for (const action of pending) {
        const claimed = await markProcessing(
          options.apiBaseUrl,
          options.heartbeatSecret,
          action.id
        );

        if (!claimed) continue;

        try {
          const result = await executeCleanupAction(
            client,
            action,
            (partial) => markProgress(
              options.apiBaseUrl,
              options.heartbeatSecret,
              action.id,
              partial
            )
          );
          await markCompleted(
            options.apiBaseUrl,
            options.heartbeatSecret,
            action.id,
            result
          );

          console.log(
            `[VEXEN CLEANUP] ${action.operation} #${action.id} en ${action.channelId}: ` +
              `${result.deletedCount}/${result.scannedCount}`
          );
        } catch (error) {
          console.error(`[VEXEN CLEANUP] Acción ${action.id} falló:`, error);
          await markFailed(
            options.apiBaseUrl,
            options.heartbeatSecret,
            action.id,
            error
          );
        }
      }

      consecutiveFailures = 0;
      nextAttemptAt = 0;
    } catch (error) {
      consecutiveFailures += 1;
      const retryMs = Math.min(
        30_000,
        intervalMs * 2 ** Math.min(consecutiveFailures, 4)
      );
      nextAttemptAt = Date.now() + retryMs;
      console.error(
        `[VEXEN CLEANUP] Error del worker. Reintento en ${retryMs} ms:`,
        error
      );
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, intervalMs);

  void tick();

  return () => {
    clearInterval(timer);
  };
}
