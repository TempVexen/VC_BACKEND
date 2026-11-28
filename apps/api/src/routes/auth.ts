import {
  createHmac,
  randomBytes
} from "node:crypto";

import type {
  FastifyInstance
} from "fastify";

import {
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

import {
  environment
} from "../config/environment.js";

import {
  authorizeStaffUser
} from "../services/staffAuthorization.js";

type DiscordTokenResponse = {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  scope: string;
};

type DiscordUser = {
  id: string;
  username: string;
  global_name: string | null;
  avatar: string | null;
  discriminator: string;
};

type PendingLogin = {
  createdAt: number;
};

type CompletedLogin = {
  createdAt: number;
  sessionToken: string;
  user: {
    id: string;
    username: string;
    displayName: string;
    avatarUrl: string | null;
  };
};

const LOGIN_TTL_MS =
  10 * 60 * 1000;

const RESULT_TTL_MS =
  5 * 60 * 1000;


const pendingLogins =
  new Map<string, PendingLogin>();

const completedLogins =
  new Map<string, CompletedLogin>();

function createSecureToken(
  bytes = 32
): string {
  return randomBytes(bytes)
    .toString("base64url");
}

function schemaIdentifier(): string {
  const schema =
    getDatabaseSchema();

  return `"${schema.replaceAll('"', '""')}"`;
}

export function hashSessionToken(
  sessionToken: string
): string {
  return createHmac(
    "sha256",
    environment.sessionSecret
  )
    .update(sessionToken)
    .digest("hex");
}
function cleanupExpired(): void {
  const now = Date.now();

  for (
    const [state, login]
    of pendingLogins
  ) {
    if (
      now - login.createdAt >
      LOGIN_TTL_MS
    ) {
      pendingLogins.delete(state);
    }
  }

  for (
    const [state, login]
    of completedLogins
  ) {
    if (
      now - login.createdAt >
      RESULT_TTL_MS
    ) {
      completedLogins.delete(state);
    }
  }
}

function discordAvatarUrl(
  user: DiscordUser
): string | null {
  if (!user.avatar) {
    return null;
  }

  return (
    `https://cdn.discordapp.com/avatars/` +
    `${user.id}/${user.avatar}.png?size=256`
  );
}

async function persistStaffSession(
  sessionToken: string,
  user: DiscordUser
): Promise<void> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const tokenHash =
    hashSessionToken(sessionToken);
await database.query(
    `
      UPDATE ${schema}.staff_sessions
      SET revoked_at = NOW()
      WHERE guild_id = $1
        AND user_id = $2
        AND revoked_at IS NULL
    `,
    [
      environment.mainGuildId,
      user.id
    ]
  );

  await database.query(
    `
      INSERT INTO ${schema}.staff_sessions (
        session_token_hash,
        guild_id,
        user_id,
        username,
        display_name,
        avatar_url,
        created_at,
        last_seen_at,
        expires_at,
        revoked_at
      )
      VALUES (
        $1,
        $2,
        $3,
        $4,
        $5,
        $6,
        NOW(),
        NOW(),
        NULL,
        NULL
      )
    `,
    [
      tokenHash,
      environment.mainGuildId,
      user.id,
      user.username,
      user.global_name ??
        user.username,
      discordAvatarUrl(user)
    ]
  );
}
async function exchangeCode(
  code: string
): Promise<DiscordTokenResponse> {
  const body =
    new URLSearchParams({
      client_id:
        environment.discordClientId,

      client_secret:
        environment.discordClientSecret,

      grant_type:
        "authorization_code",

      code,

      redirect_uri:
        environment.discordRedirectUri
    });

  const response =
    await fetch(
      "https://discord.com/api/v10/oauth2/token",
      {
        method: "POST",

        headers: {
          "Content-Type":
            "application/x-www-form-urlencoded"
        },

        body
      }
    );

  if (!response.ok) {
    throw new Error(
      `Discord rechazó el intercambio OAuth: ${response.status}`
    );
  }

  return (await response.json()) as DiscordTokenResponse;
}

async function fetchDiscordUser(
  accessToken: string
): Promise<DiscordUser> {
  const response =
    await fetch(
      "https://discord.com/api/v10/users/@me",
      {
        headers: {
          Authorization:
            `Bearer ${accessToken}`
        }
      }
    );

  if (!response.ok) {
    throw new Error(
      `Discord rechazó la consulta del usuario: ${response.status}`
    );
  }

  return (await response.json()) as DiscordUser;
}

type StaffSessionRow = {
  user_id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
};

export function bearerSessionToken(
  authorization:
    string | undefined
): string | null {
  if (!authorization) {
    return null;
  }

  const prefix =
    "Bearer ";

  if (
    !authorization.startsWith(
      prefix
    )
  ) {
    return null;
  }

  const token =
    authorization
      .slice(prefix.length)
      .trim();

  if (!token) {
    return null;
  }

  return token;
}

export async function findStaffSession(
  sessionToken: string
): Promise<StaffSessionRow | null> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const tokenHash =
    hashSessionToken(
      sessionToken
    );

  const result =
    await database.query<StaffSessionRow>(
      `
        SELECT
          user_id::TEXT,
          username,
          display_name,
          avatar_url
        FROM ${schema}.staff_sessions
        WHERE session_token_hash = $1
          AND guild_id = $2
          AND revoked_at IS NULL
        LIMIT 1
      `,
      [
        tokenHash,
        environment.mainGuildId
      ]
    );

  return result.rows[0] ?? null;
}

async function touchStaffSession(
  sessionToken: string
): Promise<void> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const tokenHash =
    hashSessionToken(
      sessionToken
    );

  await database.query(
    `
      UPDATE ${schema}.staff_sessions
      SET last_seen_at = NOW()
      WHERE session_token_hash = $1
        AND guild_id = $2
        AND revoked_at IS NULL
    `,
    [
      tokenHash,
      environment.mainGuildId
    ]
  );
}

async function revokeStaffSession(
  sessionToken: string
): Promise<boolean> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const tokenHash =
    hashSessionToken(
      sessionToken
    );

  const result =
    await database.query(
      `
        UPDATE ${schema}.staff_sessions
        SET revoked_at = NOW()
        WHERE session_token_hash = $1
          AND guild_id = $2
          AND revoked_at IS NULL
      `,
      [
        tokenHash,
        environment.mainGuildId
      ]
    );

  return (
    result.rowCount ?? 0
  ) > 0;
}
export async function authRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get(
    "/api/auth/discord/login",
    async (_request, reply) => {
      cleanupExpired();

      const state =
        createSecureToken(32);

      pendingLogins.set(
        state,
        {
          createdAt: Date.now()
        }
      );

      const authorizationUrl =
        new URL(
          "https://discord.com/oauth2/authorize"
        );

      authorizationUrl.searchParams.set(
        "response_type",
        "code"
      );

      authorizationUrl.searchParams.set(
        "client_id",
        environment.discordClientId
      );

      authorizationUrl.searchParams.set(
        "scope",
        "identify"
      );

      authorizationUrl.searchParams.set(
        "redirect_uri",
        environment.discordRedirectUri
      );

      authorizationUrl.searchParams.set(
        "state",
        state
      );

      authorizationUrl.searchParams.set(
        "prompt",
        "consent"
      );

      return reply.send({
        success: true,
        state,
        authorizationUrl:
          authorizationUrl.toString()
      });
    }
  );

  app.get<{
    Querystring: {
      code?: string;
      state?: string;
      error?: string;
      error_description?: string;
    };
  }>(
    "/api/auth/discord/callback",
    async (request, reply) => {
      cleanupExpired();

      const {
        code,
        state,
        error,
        error_description
      } = request.query;

      if (error) {
        return reply
          .type("text/html; charset=utf-8")
          .code(400)
          .send(
            `<h2>Inicio de sesión cancelado</h2>` +
            `<p>${error_description ?? error}</p>`
          );
      }

      if (!code || !state) {
        return reply
          .type("text/html; charset=utf-8")
          .code(400)
          .send(
            "<h2>Solicitud OAuth inválida.</h2>"
          );
      }

      const stored =
        pendingLogins.get(state);

      if (!stored) {
        return reply
          .type("text/html; charset=utf-8")
          .code(400)
          .send(
            "<h2>Estado OAuth inválido o expirado.</h2>"
          );
      }

      pendingLogins.delete(state);

      const token =
        await exchangeCode(code);

      const discordUser =
        await fetchDiscordUser(
          token.access_token
        );

      const authorizationBeforeSession =
        await authorizeStaffUser(
          environment.mainGuildId,
          discordUser.id
        );

      if (
        !authorizationBeforeSession.authorized
      ) {
        return reply
          .code(403)
          .type("text/html; charset=utf-8")
          .send(`
<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <title>VEXEN Control</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #080808;
      color: #ffffff;
      font-family: Arial, sans-serif;
    }

    main {
      max-width: 520px;
      padding: 32px;
      text-align: center;
    }

    p {
      color: #aaaaaa;
      line-height: 1.6;
    }
  </style>
</head>
<body>
  <main>
    <h1>Acceso no autorizado</h1>
    <p>
      Tu cuenta de Discord no tiene permiso para utilizar VEXEN Control.
    </p>
    <p>
      Puedes cerrar esta ventana.
    </p>
  </main>
</body>
</html>
          `);
      }
      const sessionToken =
        createSecureToken(48);

      await persistStaffSession(
        sessionToken,
        discordUser
      );

      completedLogins.set(
        state,
        {
          createdAt: Date.now(),

          sessionToken,

          user: {
            id:
              discordUser.id,

            username:
              discordUser.username,

            displayName:
              discordUser.global_name ??
              discordUser.username,

            avatarUrl:
              discordAvatarUrl(
                discordUser
              )
          }
        }
      );

      return reply
        .type("text/html; charset=utf-8")
        .send(`
<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <title>VEXEN Control</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #080808;
      color: #ffffff;
      font-family: Arial, sans-serif;
    }

    main {
      text-align: center;
      max-width: 520px;
      padding: 32px;
    }

    h1 {
      margin-bottom: 12px;
    }

    p {
      color: #aaaaaa;
    }
  </style>
</head>
<body>
  <main>
    <h1>VEXEN Control</h1>
    <p>
      Sesión de Discord autorizada correctamente.
      Ya puedes cerrar esta ventana y volver a VEXEN Control.
    </p>
  </main>
</body>
</html>
        `);
    }
  );

  app.get<{
    Querystring: {
      state?: string;
    };
  }>(
    "/api/auth/discord/result",
    async (request, reply) => {
      cleanupExpired();

      const state =
        request.query.state?.trim();

      if (!state) {
        return reply.code(400).send({
          success: false,
          error: "STATE_REQUIRED"
        });
      }

      if (pendingLogins.has(state)) {
        return reply.send({
          success: true,
          status: "pending"
        });
      }

      const completed =
        completedLogins.get(state);

      if (!completed) {
        return reply.code(404).send({
          success: false,
          error:
            "LOGIN_NOT_FOUND_OR_EXPIRED"
        });
      }

      completedLogins.delete(state);

      return reply.send({
        success: true,
        status: "completed",
        sessionToken:
          completed.sessionToken,
        user:
          completed.user
      });
    }
  );

  app.get(
    "/api/auth/me",
    async (request, reply) => {
      const sessionToken =
        bearerSessionToken(
          request.headers.authorization
        );

      if (!sessionToken) {
        return reply.code(401).send({
          success: false,
          error:
            "SESSION_TOKEN_REQUIRED"
        });
      }

      const session =
        await findStaffSession(
          sessionToken
        );

      if (!session) {
        return reply.code(401).send({
          success: false,
          error:
            "SESSION_INVALID"
        });
      }

      const authorizationForCurrentSession =
        await authorizeStaffUser(
          environment.mainGuildId,
          session.user_id
        );

      if (
        !authorizationForCurrentSession.authorized
      ) {
        await revokeStaffSession(
          sessionToken
        );

        return reply.code(403).send({
          success: false,
          error:
            "CONTROL_ACCESS_REVOKED"
        });
      }

      await touchStaffSession(
        sessionToken
      );

      return reply.send({
        success: true,
        user: {
          id:
            session.user_id,
          username:
            session.username,
          displayName:
            session.display_name,
          avatarUrl:
            session.avatar_url
        }
      });
    }
  );

  app.post(
    "/api/auth/logout",
    async (request, reply) => {
      const sessionToken =
        bearerSessionToken(
          request.headers.authorization
        );

      if (!sessionToken) {
        return reply.code(401).send({
          success: false,
          error:
            "SESSION_TOKEN_REQUIRED"
        });
      }

      const revoked =
        await revokeStaffSession(
          sessionToken
        );

      if (!revoked) {
        return reply.code(401).send({
          success: false,
          error:
            "SESSION_INVALID"
        });
      }

      return reply.send({
        success: true
      });
    }
  );
}


