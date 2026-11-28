import {
  Client,
  PermissionFlagsBits
} from "discord.js";

type MemberAction = {
  id: string;
  guildId: string;
  actorId: string | null;
  actionType: string;
  targetUserId: string;
  roleId: string | null;
  payload: Record<string, unknown>;
  status: string;
};

type PendingActionsResponse = {
  success: boolean;
  data?: MemberAction[];
};

type WorkerOptions = {
  apiBaseUrl: string;
  heartbeatSecret: string;
  mainGuildId: string | null;
  intervalMs?: number;
};

function apiHeaders(
  heartbeatSecret: string
): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Authorization:
      `Bearer ${heartbeatSecret}`
  };
}

async function markProcessing(
  apiBaseUrl: string,
  heartbeatSecret: string,
  actionId: string
): Promise<boolean> {
  const response = await fetch(
    `${apiBaseUrl}/api/bot/member-actions/${actionId}/processing`,
    {
      method: "POST",
      headers:
        apiHeaders(heartbeatSecret),
      body: JSON.stringify({})
    }
  );

  return response.ok;
}

async function markCompleted(
  apiBaseUrl: string,
  heartbeatSecret: string,
  actionId: string
): Promise<void> {
  const response = await fetch(
    `${apiBaseUrl}/api/bot/member-actions/${actionId}/completed`,
    {
      method: "POST",
      headers:
        apiHeaders(heartbeatSecret),
      body: JSON.stringify({
        message:
          "Acción ejecutada correctamente."
      })
    }
  );

  if (!response.ok) {
    console.error(
      `[VEXEN] No se pudo completar la acción ${actionId}: ${response.status}`
    );
  }
}

async function markFailed(
  apiBaseUrl: string,
  heartbeatSecret: string,
  actionId: string,
  error: unknown
): Promise<void> {
  const message =
    error instanceof Error
      ? error.message
      : String(error);

  const response = await fetch(
    `${apiBaseUrl}/api/bot/member-actions/${actionId}/failed`,
    {
      method: "POST",
      headers:
        apiHeaders(heartbeatSecret),
      body: JSON.stringify({
        error: message
      })
    }
  );

  if (!response.ok) {
    console.error(
      `[VEXEN] No se pudo marcar como fallida la acción ${actionId}: ${response.status}`
    );
  }
}

async function executeMemberAction(
  client: Client,
  action: MemberAction
): Promise<void> {
  const guild =
    await client.guilds.fetch(
      action.guildId
    );


  const botMember =
    guild.members.me ??
    await guild.members.fetchMe();

  const rawReason =
    typeof action.payload?.reason ===
      "string"
      ? action.payload.reason.trim()
      : "";

  const auditReason = [
    "VEXEN Control",
    action.actorId
      ? `Staff: ${action.actorId}`
      : null,
    rawReason || null
  ]
    .filter(
      (value):
        value is string =>
          Boolean(value)
    )
    .join(" | ")
    .slice(0, 512);

  if (
    action.actionType ===
    "member_unban"
  ) {
    if (
      !botMember.permissions.has(
        PermissionFlagsBits.BanMembers
      )
    ) {
      throw new Error(
        "VEXEN no tiene el permiso Banear miembros."
      );
    }

    const existingBan =
      await guild.bans
        .fetch(
          action.targetUserId
        )
        .catch(
          () => null
        );

    if (!existingBan) {
      throw new Error(
        "El usuario ya no está baneado."
      );
    }

    await guild.bans.remove(
      action.targetUserId,
      auditReason
    );

    console.log(
      `[VEXEN] ${existingBan.user.tag} fue desbaneado.`
    );

    return;
  }

  const member =
    await guild.members.fetch(
      action.targetUserId
    );
  if (
    action.actionType ===
      "member_role_add" ||
    action.actionType ===
      "member_role_remove"
  ) {
    if (!action.roleId) {
      throw new Error(
        "La acción no contiene roleId."
      );
    }

    const role =
      await guild.roles.fetch(
        action.roleId
      );

    if (!role) {
      throw new Error(
        "El rol ya no existe en Discord."
      );
    }

    if (role.id === guild.id) {
      throw new Error(
        "No se puede modificar el rol @everyone."
      );
    }

    if (
      role.name
        .toUpperCase()
        .startsWith("INT-")
    ) {
      throw new Error(
        "Los roles internos INT-* están protegidos y no pueden modificarse desde VEXEN Control."
      );
    }

    if (role.managed) {
      throw new Error(
        "El rol está administrado por Discord o una integración."
      );
    }

    if (
      !botMember.permissions.has(
        PermissionFlagsBits.ManageRoles
      )
    ) {
      throw new Error(
        "VEXEN no tiene el permiso Gestionar roles."
      );
    }

    if (
      botMember.roles.highest.position <=
      role.position
    ) {
      throw new Error(
        "El rol está al mismo nivel o por encima del rol más alto de VEXEN."
      );
    }

    if (
      action.actionType ===
      "member_role_add"
    ) {
      if (
        member.roles.cache.has(
          role.id
        )
      ) {
        return;
      }

      await member.roles.add(
        role,
        auditReason
      );

      console.log(
        `[VEXEN] Rol ${role.name} añadido a ${member.user.tag}.`
      );

      return;
    }

    if (
      !member.roles.cache.has(
        role.id
      )
    ) {
      return;
    }

    await member.roles.remove(
      role,
      auditReason
    );

    console.log(
      `[VEXEN] Rol ${role.name} retirado de ${member.user.tag}.`
    );

    return;
  }

  const moderationActions = [
    "member_timeout",
    "member_timeout_remove",
    "member_kick",
    "member_ban"
  ];

  if (
    !moderationActions.includes(
      action.actionType
    )
  ) {
    throw new Error(
      `Tipo de acción todavía no soportado: ${action.actionType}`
    );
  }

  if (
    member.id ===
    guild.ownerId
  ) {
    throw new Error(
      "No se pueden ejecutar acciones de moderación contra el propietario del servidor."
    );
  }

  if (
    botMember.roles.highest.position <=
    member.roles.highest.position
  ) {
    throw new Error(
      "El miembro está al mismo nivel o por encima de VEXEN."
    );
  }

  if (
    action.actionType ===
    "member_timeout"
  ) {
    if (
      !botMember.permissions.has(
        PermissionFlagsBits.ModerateMembers
      )
    ) {
      throw new Error(
        "VEXEN no tiene el permiso Moderar miembros."
      );
    }

    if (!member.moderatable) {
      throw new Error(
        "VEXEN no puede aplicar timeout a este miembro."
      );
    }

    const durationMs =
      action.payload?.durationMs;

    if (
      typeof durationMs !==
        "number" ||
      !Number.isFinite(
        durationMs
      ) ||
      durationMs < 60_000 ||
      durationMs >
        28 * 24 * 60 * 60 * 1000
    ) {
      throw new Error(
        "La duración del timeout no es válida."
      );
    }

    await member.timeout(
      Math.floor(durationMs),
      auditReason
    );

    console.log(
      `[VEXEN] Timeout aplicado a ${member.user.tag}.`
    );

    return;
  }

  if (
    action.actionType ===
    "member_timeout_remove"
  ) {
    if (
      !botMember.permissions.has(
        PermissionFlagsBits.ModerateMembers
      )
    ) {
      throw new Error(
        "VEXEN no tiene el permiso Moderar miembros."
      );
    }

    if (!member.moderatable) {
      throw new Error(
        "VEXEN no puede modificar el timeout de este miembro."
      );
    }

    await member.timeout(
      null,
      auditReason
    );

    console.log(
      `[VEXEN] Timeout retirado de ${member.user.tag}.`
    );

    return;
  }

  if (
    action.actionType ===
    "member_kick"
  ) {
    if (
      !botMember.permissions.has(
        PermissionFlagsBits.KickMembers
      )
    ) {
      throw new Error(
        "VEXEN no tiene el permiso Expulsar miembros."
      );
    }

    if (!member.kickable) {
      throw new Error(
        "VEXEN no puede expulsar a este miembro."
      );
    }

    const userTag =
      member.user.tag;

    await member.kick(
      auditReason
    );

    console.log(
      `[VEXEN] ${userTag} fue expulsado.`
    );

    return;
  }

  if (
    action.actionType ===
    "member_ban"
  ) {
    if (
      !botMember.permissions.has(
        PermissionFlagsBits.BanMembers
      )
    ) {
      throw new Error(
        "VEXEN no tiene el permiso Banear miembros."
      );
    }

    if (!member.bannable) {
      throw new Error(
        "VEXEN no puede banear a este miembro."
      );
    }

    const rawDeleteSeconds =
      action.payload
        ?.deleteMessageSeconds;

    const deleteMessageSeconds =
      typeof rawDeleteSeconds ===
        "number" &&
      Number.isFinite(
        rawDeleteSeconds
      )
        ? Math.max(
            0,
            Math.min(
              604_800,
              Math.floor(
                rawDeleteSeconds
              )
            )
          )
        : 0;

    const userTag =
      member.user.tag;

    await guild.members.ban(
      member.id,
      {
        reason:
          auditReason,
        deleteMessageSeconds
      }
    );

    console.log(
      `[VEXEN] ${userTag} fue baneado.`
    );

    return;
  }
}
async function processPendingActions(
  client: Client,
  options: WorkerOptions
): Promise<void> {
  if (
    !client.isReady() ||
    !options.mainGuildId
  ) {
    return;
  }

  const url =
    new URL(
      "/api/bot/member-actions/pending",
      options.apiBaseUrl
    );

  url.searchParams.set(
    "guildId",
    options.mainGuildId
  );

  const response =
    await fetch(url, {
      headers:
        apiHeaders(
          options.heartbeatSecret
        )
    });

  if (!response.ok) {
    throw new Error(
      `La API rechazó la consulta de acciones: ${response.status}`
    );
  }

  const payload =
    await response.json() as
      PendingActionsResponse;

  const actions =
    payload.data ?? [];

  for (const action of actions) {
    const claimed =
      await markProcessing(
        options.apiBaseUrl,
        options.heartbeatSecret,
        action.id
      );

    if (!claimed) {
      continue;
    }

    try {
      await executeMemberAction(
        client,
        action
      );

      await markCompleted(
        options.apiBaseUrl,
        options.heartbeatSecret,
        action.id
      );
    } catch (error) {
      console.error(
        `[VEXEN] Falló la acción ${action.id}:`,
        error
      );

      await markFailed(
        options.apiBaseUrl,
        options.heartbeatSecret,
        action.id,
        error
      );
    }
  }
}

export function startMemberActionWorker(
  client: Client,
  options: WorkerOptions
): () => void {
  const intervalMs =
    options.intervalMs ?? 3_000;

  let running = false;
  let consecutiveFailures = 0;
  let nextAttemptAt = 0;

  const run = async (): Promise<void> => {
    if (running || Date.now() < nextAttemptAt) {
      return;
    }

    running = true;

    try {
      await processPendingActions(
        client,
        options
      );
      consecutiveFailures = 0;
      nextAttemptAt = 0;
    } catch (error) {
      consecutiveFailures += 1;
      const retryMs = Math.min(
        30_000,
        intervalMs * 2 ** Math.min(consecutiveFailures, 4)
      );
      nextAttemptAt = Date.now() + retryMs;
      console.warn(
        `[VEXEN] No se pudieron consultar las acciones pendientes. Reintento en ${retryMs} ms:`,
        error
      );
    } finally {
      running = false;
    }
  };

  void run();

  const timer =
    setInterval(
      () => {
        void run();
      },
      intervalMs
    );

  return () => {
    clearInterval(timer);
  };
}


