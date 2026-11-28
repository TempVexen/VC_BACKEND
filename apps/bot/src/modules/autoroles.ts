import {
  Events,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
  type GuildMember,
  type Role
} from "discord.js";

import {
  addAuditLog,
  getDatabasePool,
  getDatabaseSchema,
  isGuildWhitelisted
} from "@vexmod/database";

type AutoroleModuleOptions = {
  mainGuildId: string | null;
};

function schemaIdentifier(): string {
  const schema = getDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

async function getAutoroleIds(guildId: string): Promise<string[]> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();

  const result = await database.query(
    `
      SELECT role_id
      FROM ${schema}.autoroles
      WHERE guild_id = $1
        AND enabled = TRUE
      ORDER BY created_at ASC
    `,
    [guildId]
  );

  return result.rows.map(
    (row: { role_id: string }) => String(row.role_id)
  );
}

async function saveAutorole(
  guildId: string,
  roleId: string
): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();

  await database.query(
    `
      INSERT INTO ${schema}.autoroles (
        guild_id,
        role_id,
        enabled,
        created_at
      )
      VALUES ($1, $2, TRUE, NOW())
      ON CONFLICT (guild_id, role_id)
      DO UPDATE SET enabled = TRUE
    `,
    [guildId, roleId]
  );
}

async function deleteAutorole(
  guildId: string,
  roleId: string
): Promise<void> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();

  await database.query(
    `
      DELETE FROM ${schema}.autoroles
      WHERE guild_id = $1
        AND role_id = $2
    `,
    [guildId, roleId]
  );
}

async function respond(
  interaction: ChatInputCommandInteraction,
  content: string
): Promise<void> {
  if (interaction.replied || interaction.deferred) {
    await interaction.followUp({
      content,
      ephemeral: true
    });

    return;
  }

  await interaction.reply({
    content,
    ephemeral: true
  });
}

async function requireAuthorizedGuild(
  interaction: ChatInputCommandInteraction
): Promise<boolean> {
  if (!interaction.guildId || !interaction.guild) {
    await respond(
      interaction,
      "❌ Este comando solo funciona dentro de un servidor."
    );

    return false;
  }

  const whitelisted = await isGuildWhitelisted(
    interaction.guildId
  );

  if (!whitelisted) {
    await respond(
      interaction,
      "❌ Este servidor no está autorizado para utilizar VEXEN."
    );

    return false;
  }

  return true;
}

function canManageRole(
  guild: Guild,
  role: Role
): {
  allowed: boolean;
  reason?: string;
} {
  if (role.id === guild.id) {
    return {
      allowed: false,
      reason: "No se puede utilizar el rol @everyone."
    };
  }

  if (role.managed) {
    return {
      allowed: false,
      reason:
        "Ese rol está administrado por una integración o por otro bot."
    };
  }

  const botMember = guild.members.me;

  if (!botMember) {
    return {
      allowed: false,
      reason: "No se pudo comprobar la jerarquía de VEXEN."
    };
  }

  if (
    botMember.roles.highest.comparePositionTo(role) <= 0
  ) {
    return {
      allowed: false,
      reason:
        "El rol de VEXEN debe estar por encima del rol seleccionado."
    };
  }

  return {
    allowed: true
  };
}

async function handleAdd(
  interaction: ChatInputCommandInteraction
): Promise<void> {
  if (!interaction.guildId || !interaction.guild) {
    return;
  }

  const selectedRole = interaction.options.getRole(
    "rol",
    true
  );

  const role =
    interaction.guild.roles.cache.get(selectedRole.id) ??
    await interaction.guild.roles
      .fetch(selectedRole.id)
      .catch(() => null);

  if (!role) {
    await respond(
      interaction,
      "❌ No se pudo encontrar el rol seleccionado."
    );

    return;
  }

  const validation = canManageRole(
    interaction.guild,
    role
  );

  if (!validation.allowed) {
    await respond(
      interaction,
      `❌ ${validation.reason}`
    );

    return;
  }

  await saveAutorole(
    interaction.guildId,
    role.id
  );

  await addAuditLog({
    guildId: interaction.guildId,
    actorId: interaction.user.id,
    action: "autorole_added",
    targetType: "role",
    targetId: role.id,
    metadata: {
      roleName: role.name
    }
  });

  await respond(
    interaction,
    `✅ ${role} será asignado automáticamente a los nuevos miembros.`
  );
}

async function handleRemove(
  interaction: ChatInputCommandInteraction
): Promise<void> {
  if (!interaction.guildId) {
    return;
  }

  const role = interaction.options.getRole(
    "rol",
    true
  );

  await deleteAutorole(
    interaction.guildId,
    role.id
  );

  await addAuditLog({
    guildId: interaction.guildId,
    actorId: interaction.user.id,
    action: "autorole_removed",
    targetType: "role",
    targetId: role.id,
    metadata: {
      roleName: role.name
    }
  });

  await respond(
    interaction,
    `✅ ${role} fue eliminado del sistema de autoroles.`
  );
}

async function handleList(
  interaction: ChatInputCommandInteraction
): Promise<void> {
  if (!interaction.guildId || !interaction.guild) {
    return;
  }

  const roleIds = await getAutoroleIds(
    interaction.guildId
  );

  if (roleIds.length === 0) {
    await respond(
      interaction,
      "No hay autoroles configurados en este servidor."
    );

    return;
  }

  const lines = roleIds.map((roleId) => {
    const role = interaction.guild?.roles.cache.get(roleId);

    return role
      ? `• ${role} — \`${role.id}\``
      : `• Rol eliminado — \`${roleId}\``;
  });

  await respond(
    interaction,
    `**Autoroles configurados:**\n\n${lines.join("\n")}`
  );
}

async function handleAutoroleCommand(
  interaction: ChatInputCommandInteraction
): Promise<void> {
  if (
    !interaction.memberPermissions?.has(
      PermissionFlagsBits.Administrator
    )
  ) {
    await respond(
      interaction,
      "❌ Solo los administradores pueden configurar autoroles."
    );

    return;
  }

  if (!await requireAuthorizedGuild(interaction)) {
    return;
  }

  const subcommand = interaction.options.getSubcommand();

  if (subcommand === "agregar") {
    await handleAdd(interaction);
    return;
  }

  if (subcommand === "quitar") {
    await handleRemove(interaction);
    return;
  }

  if (subcommand === "listar") {
    await handleList(interaction);
  }
}

async function assignAutoroles(
  member: GuildMember
): Promise<void> {
  const authorized = await isGuildWhitelisted(
    member.guild.id
  );

  if (!authorized) {
    return;
  }

  const roleIds = await getAutoroleIds(
    member.guild.id
  );

  if (roleIds.length === 0) {
    return;
  }

  const assignedRoles: string[] = [];

  for (const roleId of roleIds) {
    const role =
      member.guild.roles.cache.get(roleId) ??
      await member.guild.roles.fetch(roleId).catch(() => null);

    if (!role) {
      continue;
    }

    const validation = canManageRole(
      member.guild,
      role
    );

    if (!validation.allowed) {
      console.warn(
        `[VEXEN AUTOROLES] No se pudo asignar ${role.name}: ${validation.reason}`
      );

      continue;
    }

    try {
      await member.roles.add(
        role,
        "Autorol configurado mediante VEXEN"
      );

      assignedRoles.push(role.id);
    } catch (error) {
      console.error(
        `[VEXEN AUTOROLES] Error asignando ${role.name} a ${member.user.tag}:`,
        error
      );
    }
  }

  if (assignedRoles.length > 0) {
    await addAuditLog({
      guildId: member.guild.id,
      actorId: member.user.id,
      action: "autoroles_assigned",
      targetType: "member",
      targetId: member.id,
      metadata: {
        username: member.user.tag,
        roleIds: assignedRoles
      }
    });

    console.log(
      `[VEXEN AUTOROLES] ${assignedRoles.length} rol(es) asignado(s) a ${member.user.tag}.`
    );
  }
}

export function registerAutoroleModule(
  client: Client,
  options: AutoroleModuleOptions
): void {
  // /autorol se registra desde commandSurface.ts; aquí solo vive su handler.

  client.on(Events.InteractionCreate, async (interaction) => {
    if (
      !interaction.isChatInputCommand() ||
      interaction.commandName !== "autorol"
    ) {
      return;
    }

    try {
      await handleAutoroleCommand(interaction);
    } catch (error) {
      console.error(
        "[VEXEN AUTOROLES] Error procesando el comando:",
        error
      );

      await respond(
        interaction,
        "❌ Ocurrió un error procesando la configuración del autorol."
      ).catch(() => undefined);
    }
  });

  client.on(Events.GuildMemberAdd, async (member) => {
    try {
      await assignAutoroles(member);
    } catch (error) {
      console.error(
        "[VEXEN AUTOROLES] Error procesando un nuevo miembro:",
        error
      );
    }
  });
}
