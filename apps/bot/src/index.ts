import { startDiscordActionWorker } from "./modules/discordActionWorker.js";
import { startTemporaryVoiceSystem } from "./modules/temporaryVoiceSystem.js";
import { startQuickCommands } from "./modules/quickCommands.js";
import { syncVexenCommandSurface } from "./modules/commandSurface.js";
import { startServerAdministrationModule } from "./modules/serverAdministration.js";
import { startCleanupActionWorker } from "./modules/cleanupActions.js";
import { startAuditLogDiscordWorker } from "./modules/auditLogDiscord.js";
import { startGuildProfileSync } from "./modules/guildProfile.js";
import { startGuildBanSync } from "./modules/guildBans.js";
import { registerGuildStatisticsModule } from "./modules/guildStatistics.js";
import { registerRolePanelModule } from "./modules/rolePanels.js";
import { registerAutoroleModule } from "./modules/autoroles.js";
import { startMemberActionWorker } from "./modules/memberActions.js";
import { startEmbedActionWorker } from "./modules/embedActions.js";
import { startRolePanelActionWorker } from "./modules/rolePanelActions.js";
import { startTicketSystem } from "./modules/ticketSystem.js";
import { startVerificationSystem } from "./modules/verificationSystem.js";

import dotenv from "dotenv";

dotenv.config({
  path: new URL("../.env", import.meta.url)
});

import {
  Client,
  Events,
  GatewayIntentBits,
  type Guild
} from "discord.js";

import {
  addAuditLog,
  addWhitelistedGuild,
  closeDatabase,
  initializeDatabase,
  isGuildWhitelisted
} from "@vexmod/database";

const discordToken = process.env.DISCORD_TOKEN?.trim();
const ownerId = process.env.OWNER_ID?.trim() || null;
const mainGuildId = process.env.GUILD_ID?.trim() || null;

const apiBaseUrl =
  process.env.API_BASE_URL?.trim() ||
  "http://127.0.0.1:3001";

const heartbeatSecret =
  process.env.BOT_HEARTBEAT_SECRET?.trim();

const parsedHeartbeatInterval = Number.parseInt(
  process.env.HEARTBEAT_INTERVAL_MS ?? "10000",
  10
);

const heartbeatInterval =
  Number.isInteger(parsedHeartbeatInterval) &&
  parsedHeartbeatInterval >= 5_000
    ? parsedHeartbeatInterval
    : 10_000;

if (!discordToken) {
  throw new Error(
    "DISCORD_TOKEN no está configurado en apps/bot/.env"
  );
}

if (!heartbeatSecret) {
  throw new Error(
    "BOT_HEARTBEAT_SECRET no está configurado."
  );
}

const devPresence =
  process.env.VEXEN_DEV_PRESENCE?.trim().toLowerCase();

// VEXEN_DEV_PRESENCE_SWITCH_V2
// "invisible" fuerza presencia invisible. Cualquier otro valor conserva la presencia normal.
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates],
  ...(devPresence === "invisible"
    ? { presence: { status: "invisible" as const } }
    : {})
});

let heartbeatTimer: NodeJS.Timeout | null = null;
let stopMemberActionWorker: (() => void) | null = null;
let stopEmbedActionWorker: (() => void) | null = null;
let stopRolePanelActionWorker: (() => void) | null = null;
let stopAuditLogDiscordWorker: (() => void) | null = null;
let stopCleanupActionWorker: (() => void) | null = null;
let stopServerAdministrationModule: (() => void) | null = null;
let stopTicketSystem: (() => void) | null = null;
let stopVerificationSystem: (() => void) | null = null;
let stopQuickCommands: (() => void) | null = null;
let stopDiscordActionWorker: (() => void) | null = null;
let stopTemporaryVoiceSystem: (() => void) | null = null;
startGuildProfileSync(client);
startGuildBanSync(client);

registerGuildStatisticsModule(client, {
  mainGuildId,
  intervalMs: 3_600_000
});

registerRolePanelModule(client, {
  mainGuildId
});

registerAutoroleModule(client, {
  mainGuildId
});

async function sendHeartbeat(): Promise<void> {
  if (!client.user) {
    return;
  }

  try {
    const response = await fetch(
      `${apiBaseUrl}/api/bot/heartbeat`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${heartbeatSecret}`
        },
        body: JSON.stringify({
          username: client.user.tag,
          guildCount: client.guilds.cache.size,
          latency: Math.max(0, Math.round(client.ws.ping)),
          intents: [
            "Guilds",
            "GuildMembers",
            "GuildModeration",
            "GuildMessages",
            "MessageContent",
            "GuildVoiceStates"],
          permissions: mainGuildId
            ? client.guilds.cache.get(mainGuildId)?.members.me?.permissions.toArray() ?? []
            : []
        })
      }
    );

    if (!response.ok) {
      console.error(
        `[VEXEN] Heartbeat rechazado por la API: ${response.status}`
      );
    }
  } catch {
    console.warn(
      "[VEXEN] API no disponible. Discord seguirá funcionando."
    );
  }
}

async function authorizeMainGuild(): Promise<void> {
  if (!mainGuildId) {
    return;
  }

  const guild = client.guilds.cache.get(mainGuildId);

  await addWhitelistedGuild({
    guildId: mainGuildId,
    guildName: guild?.name ?? null,
    licensedBy: ownerId
  });

  console.log(
    `[VEXEN] Servidor principal autorizado: ${mainGuildId}`
  );
}

async function enforceGuildWhitelist(
  guild: Guild
): Promise<boolean> {
  const authorized = await isGuildWhitelisted(guild.id);

  if (authorized) {
    return true;
  }

  console.warn(
    `[VEXEN] Servidor no autorizado: ${guild.name} (${guild.id})`
  );

  await addAuditLog({
    guildId: guild.id,
    action: "guild_access_denied",
    targetType: "guild",
    targetId: guild.id,
    metadata: {
      guildName: guild.name
    }
  });

  try {
    await guild.leave();

    console.warn(
      `[VEXEN] Se abandonó el servidor no autorizado: ${guild.id}`
    );
  } catch (error) {
    console.error(
      `[VEXEN] No se pudo abandonar el servidor ${guild.id}:`,
      error
    );
  }

  return false;
}

async function verifyConnectedGuilds(): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    await enforceGuildWhitelist(guild);
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  try {
    await initializeDatabase();
    await authorizeMainGuild();
    await verifyConnectedGuilds();

    console.log(
      `[VEXEN] Conectado como ${readyClient.user.tag}`
    );

    console.log(
      `[VEXEN] Servidores autorizados conectados: ${readyClient.guilds.cache.size}`
    );

    await addAuditLog({
      action: "bot_started",
      targetType: "bot",
      targetId: readyClient.user.id,
      metadata: {
        username: readyClient.user.tag,
        guildCount: readyClient.guilds.cache.size
      }
    });

    await sendHeartbeat();

    heartbeatTimer = setInterval(() => {
      void sendHeartbeat();
    }, heartbeatInterval);

stopMemberActionWorker = startMemberActionWorker(
  client,
  {
    apiBaseUrl,
    heartbeatSecret,
    mainGuildId,
    intervalMs: 1_000
  }
);

stopEmbedActionWorker = startEmbedActionWorker(
  client,
  {
    apiBaseUrl,
    heartbeatSecret,
    mainGuildId,
    intervalMs: 1_000
  }
);

    stopRolePanelActionWorker = startRolePanelActionWorker(
      client,
      {
        apiBaseUrl,
        heartbeatSecret,
        mainGuildId,
        intervalMs: 1_000
      }
    );

stopAuditLogDiscordWorker = startAuditLogDiscordWorker(
  client,
  {
    mainGuildId,
    intervalMs: 1_500
  }
);

stopCleanupActionWorker = startCleanupActionWorker(
  client,
  {
    apiBaseUrl,
    heartbeatSecret,
    mainGuildId,
    intervalMs: 1_000,
    scheduleIntervalMs: 30_000
  }
);

stopServerAdministrationModule = startServerAdministrationModule(
  client,
  {
    mainGuildId,
    intervalMs: 1_000,
    syncIntervalMs: 15_000
  }
);

stopTicketSystem = startTicketSystem(
  client,
  {
    mainGuildId,
    intervalMs: 1_000
  }
);

stopVerificationSystem = startVerificationSystem(
  client,
  {
    mainGuildId,
    intervalMs: 1_000
  }
);

stopTemporaryVoiceSystem = startTemporaryVoiceSystem(client, {
  mainGuildId,
  reconcileIntervalMs: 60_000
});
stopDiscordActionWorker = startDiscordActionWorker(client, {
  mainGuildId,
  fallbackIntervalMs: 1_000
});
stopQuickCommands = startQuickCommands(client, { mainGuildId });

    await syncVexenCommandSurface(client, mainGuildId);
  } catch (error) {
    console.error(
      "[VEXEN] Falló la inicialización del bot:",
      error
    );

    await client.destroy();
    await closeDatabase();
    process.exitCode = 1;
  }
});

client.on(Events.GuildCreate, async (guild) => {
  try {
    await enforceGuildWhitelist(guild);
  } catch (error) {
    console.error(
      `[VEXEN] Error verificando el servidor ${guild.id}:`,
      error
    );
  }
});

client.on(Events.GuildDelete, async (guild) => {
  try {
    await addAuditLog({
      guildId: guild.id,
      action: "guild_removed",
      targetType: "guild",
      targetId: guild.id,
      metadata: {
        guildName: guild.name
      }
    });
  } catch (error) {
    console.error(
      "[VEXEN] No se pudo registrar la salida del servidor:",
      error
    );
  }
});

client.on(Events.Error, (error) => {
  console.error("[VEXEN] Error de Discord:", error);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`[VEXEN] Cerrando por ${signal}...`);

  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

if (stopMemberActionWorker) {
  stopMemberActionWorker();
  stopMemberActionWorker = null;
}

if (stopEmbedActionWorker) {
  stopEmbedActionWorker();
  stopEmbedActionWorker = null;
}

  if (stopRolePanelActionWorker) {
    stopRolePanelActionWorker();
    stopRolePanelActionWorker = null;
  }

  if (stopAuditLogDiscordWorker) {
    stopAuditLogDiscordWorker();
    stopAuditLogDiscordWorker = null;
  }

  if (stopCleanupActionWorker) {
    stopCleanupActionWorker();
    stopCleanupActionWorker = null;
  }

  if (stopServerAdministrationModule) {
    stopServerAdministrationModule();
    stopServerAdministrationModule = null;
  }

  if (stopTicketSystem) {
    stopTicketSystem();
    stopTicketSystem = null;
  }

  if (stopVerificationSystem) {
    stopVerificationSystem();
    stopVerificationSystem = null;
  }

  if (stopDiscordActionWorker) {
    stopDiscordActionWorker();
    stopDiscordActionWorker = null;
  }
  if (stopTemporaryVoiceSystem) {
    stopTemporaryVoiceSystem();
    stopTemporaryVoiceSystem = null;
  }
  if (stopQuickCommands) {
    stopQuickCommands();
    stopQuickCommands = null;
  }
  client.destroy();
  await closeDatabase();

  process.exit(0);
}

process.once("SIGINT", () => {
  void shutdown("SIGINT");
});

process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});

void client.login(discordToken);
