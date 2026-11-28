import dotenv from "dotenv";

dotenv.config();

const parsedPort = Number.parseInt(
  process.env.API_PORT ??
    process.env.PORT ??
    "3001",
  10
);

if (
  !Number.isInteger(parsedPort) ||
  parsedPort < 1 ||
  parsedPort > 65535
) {
  throw new Error(
    "API_PORT/PORT debe contener un puerto válido."
  );
}

function requireEnvironmentVariable(
  name: string
): string {
  const value =
    process.env[name]?.trim();

  if (!value) {
    throw new Error(
      `${name} no está configurado.`
    );
  }

  return value;
}

const botHeartbeatSecret =
  requireEnvironmentVariable(
    "BOT_HEARTBEAT_SECRET"
  );

const discordClientId =
  requireEnvironmentVariable(
    "DISCORD_CLIENT_ID"
  );

const discordClientSecret =
  requireEnvironmentVariable(
    "DISCORD_CLIENT_SECRET"
  );

const discordRedirectUri =
  requireEnvironmentVariable(
    "DISCORD_REDIRECT_URI"
  );

const sessionSecret =
  requireEnvironmentVariable(
    "SESSION_SECRET"
  );

const mainGuildId =
  requireEnvironmentVariable(
    "MAIN_GUILD_ID"
  );

let parsedRedirectUri: URL;

try {
  parsedRedirectUri =
    new URL(discordRedirectUri);
} catch {
  throw new Error(
    "DISCORD_REDIRECT_URI no contiene una URL válida."
  );
}

if (
  parsedRedirectUri.protocol !== "http:" &&
  parsedRedirectUri.protocol !== "https:"
) {
  throw new Error(
    "DISCORD_REDIRECT_URI debe utilizar HTTP o HTTPS."
  );
}

export const environment =
  Object.freeze({
    nodeEnv:
      process.env.NODE_ENV?.trim() ||
      "development",

    host:
      process.env.API_HOST?.trim() ||
      "127.0.0.1",

    port: parsedPort,

    desktopOrigin:
      process.env.DESKTOP_ORIGIN?.trim() ||
      "http://localhost:5173",

    botHeartbeatSecret,

    discordClientId,
    discordClientSecret,
    discordRedirectUri,
    sessionSecret,
    mainGuildId
  });