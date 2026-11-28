import {
  PermissionFlagsBits,
  SlashCommandBuilder,
  type Client,
  type Guild
} from "discord.js";

export const VEXEN_COMMAND_SURFACE_VERSION = "4.7";

const LEGACY_COMMAND_NAMES = new Set([
  "tickets_config",
  "ticket_cerrar",
  "tickets_panel",
  "tickets_guia_staff",
  "verificacion_config",
  "verificacion_panel",
  "roles_config",
  "roles_adicionales",
  "guia_servidor",
  "autorol_config",
  "panelroles_config"
]);

function commandDefinitions() {
  return [
    new SlashCommandBuilder()
      .setName("autorol")
      .setDescription("Consulta rápida de autoroles")
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addSubcommand((sub) =>
        sub.setName("listar").setDescription("Muestra todos los autoroles configurados")
      ),

    new SlashCommandBuilder()
      .setName("panelroles")
      .setDescription("Consulta rápida de paneles de roles")
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addSubcommand((sub) =>
        sub.setName("listar").setDescription("Muestra los paneles activos")
      ),

    new SlashCommandBuilder()
      .setName("ticket")
      .setDescription("Acciones rápidas del sistema de tickets")
      .addSubcommand((sub) =>
        sub.setName("listar").setDescription("Muestra los tickets abiertos que puedes atender")
      )
      .addSubcommand((sub) =>
        sub.setName("info").setDescription("Muestra información del ticket del canal actual")
      )
      .addSubcommand((sub) =>
        sub
          .setName("cerrar")
          .setDescription("Cierra el ticket del canal actual")
          .addStringOption((option) =>
            option
              .setName("resultado")
              .setDescription("Resultado del cierre")
              .setRequired(true)
              .addChoices(
                { name: "Problema solucionado", value: "resolved" },
                { name: "Problema no resuelto", value: "unresolved" },
                { name: "Cierre administrativo", value: "administrative" }
              )
          )
          .addStringOption((option) =>
            option
              .setName("nota")
              .setDescription("Nota final opcional")
              .setRequired(false)
              .setMaxLength(1000)
          )
      ),

    new SlashCommandBuilder()
      .setName("verificacion")
      .setDescription("Consultas rápidas del sistema de verificación")
      .addSubcommand((sub) =>
        sub
          .setName("listar")
          .setDescription("Muestra transferencias y roles globales configurados")
      ),

    new SlashCommandBuilder()
      .setName("verificar")
      .setDescription("Reintenta o fuerza la verificación de un miembro")
      .addUserOption((option) =>
        option
          .setName("usuario")
          .setDescription("Miembro cuya verificación deseas ejecutar")
          .setRequired(true)
      )
      .addRoleOption((option) =>
        option
          .setName("transferencia")
          .setDescription("Rol de incorporación a aplicar aunque el miembro ya no lo tenga")
          .setRequired(false)
      ),

    new SlashCommandBuilder()
      .setName("limpieza")
      .setDescription("Consulta rápida de Limpieza")
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addSubcommand((sub) =>
        sub.setName("estado").setDescription("Muestra el estado y la próxima limpieza")
      ),

    new SlashCommandBuilder()
      .setName("limpiar")
      .setDescription("Ejecuta una limpieza manual en los canales configurados")
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    new SlashCommandBuilder()
      .setName("miembro")
      .setDescription("Consulta rápidamente un miembro")
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addUserOption((option) =>
        option.setName("usuario").setDescription("Miembro a consultar").setRequired(true)
      ),

    new SlashCommandBuilder()
      .setName("estado")
      .setDescription("Muestra el estado operativo de VEXEN")
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  ];
}

const DESIRED_NAMES = new Set(commandDefinitions().map((builder) => builder.toJSON().name));
const MANAGED_GLOBAL_NAMES = new Set([...DESIRED_NAMES, ...LEGACY_COMMAND_NAMES]);

async function removeManagedGlobalCommands(client: Client): Promise<number> {
  if (!client.application) return 0;
  const commands = await client.application.commands.fetch();
  let removed = 0;
  for (const command of commands.values()) {
    if (!MANAGED_GLOBAL_NAMES.has(command.name)) continue;
    await client.application.commands.delete(command.id);
    removed += 1;
    console.log(`[VEXEN COMMANDS] Eliminado comando global heredado /${command.name}.`);
  }
  return removed;
}

async function syncGuild(guild: Guild): Promise<{ created: number; edited: number; removed: number }> {
  const current = await guild.commands.fetch();
  let created = 0;
  let edited = 0;
  let removed = 0;

  for (const command of current.values()) {
    if (!LEGACY_COMMAND_NAMES.has(command.name)) continue;
    await guild.commands.delete(command.id);
    removed += 1;
    console.log(`[VEXEN COMMANDS] Eliminado /${command.name} heredado en ${guild.name}.`);
  }

  for (const builder of commandDefinitions()) {
    const data = builder.toJSON();
    const existing = current.find((command) => command.name === data.name);
    if (existing) {
      await guild.commands.edit(existing.id, data);
      edited += 1;
    } else {
      await guild.commands.create(data);
      created += 1;
    }
  }

  return { created, edited, removed };
}

export async function syncVexenCommandSurface(
  client: Client,
  preferredGuildId: string | null
): Promise<void> {
  const globalRemoved = await removeManagedGlobalCommands(client).catch((error) => {
    console.warn("[VEXEN COMMANDS] No se pudieron limpiar comandos globales heredados:", error);
    return 0;
  });

  const guilds: Guild[] = [];
  if (preferredGuildId) {
    const guild = client.guilds.cache.get(preferredGuildId) ?? await client.guilds.fetch(preferredGuildId);
    guilds.push(guild);
  } else {
    guilds.push(...client.guilds.cache.values());
  }

  if (!guilds.length) {
    console.warn("[VEXEN COMMANDS] No hay servidores disponibles para sincronizar comandos.");
    return;
  }

  for (const guild of guilds) {
    const result = await syncGuild(guild);
    console.log(
      `[VEXEN COMMANDS] Superficie V${VEXEN_COMMAND_SURFACE_VERSION} sincronizada en ${guild.name}: ` +
      `${DESIRED_NAMES.size} comandos activos, ${result.created} creados, ${result.edited} actualizados, ` +
      `${result.removed + globalRemoved} heredados eliminados.`
    );
  }
}
