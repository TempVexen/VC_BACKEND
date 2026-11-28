export type BotStatus = {
  online: boolean;
  username: string | null;
  guildCount: number;
  latency: number | null;
  lastHeartbeat: string | null;
  intents: string[];
  permissions: string[];
};

const HEARTBEAT_TIMEOUT_MS = 20_000;

let botStatus: BotStatus = {
  online: false,
  username: null,
  guildCount: 0,
  latency: null,
  lastHeartbeat: null,
  intents: [],
  permissions: []
};

export function registerBotHeartbeat(input: {
  username: string;
  guildCount: number;
  latency: number;
  intents?: string[];
  permissions?: string[];
}): BotStatus {
  botStatus = {
    online: true,
    username: input.username,
    guildCount: input.guildCount,
    latency: input.latency,
    lastHeartbeat: new Date().toISOString(),
    intents: [...new Set(input.intents ?? [])],
    permissions: [...new Set(input.permissions ?? [])]
  };

  return getBotStatus();
}

export function getBotStatus(): BotStatus {
  const lastHeartbeatTime = botStatus.lastHeartbeat
    ? new Date(botStatus.lastHeartbeat).getTime()
    : 0;

  const heartbeatExpired =
    Date.now() - lastHeartbeatTime > HEARTBEAT_TIMEOUT_MS;

  if (heartbeatExpired) {
    return {
      ...botStatus,
      online: false
    };
  }

  return { ...botStatus };
}
