import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Events,
  PermissionFlagsBits,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type GuildMember
} from "discord.js";

import {
  getDatabasePool,
  getDatabaseSchema,
  getTicketsDatabaseSchema,
  getVerificationDatabaseSchema
} from "@vexmod/database";

import { VEXEN_COMMAND_SURFACE_VERSION } from "./commandSurface.js";

type QuickOptions = { mainGuildId: string | null };

function q(name: string): string { return `"${name.replaceAll('"','""')}"`; }
function mainSchema(): string { return q(getDatabaseSchema()); }
function ticketsSchema(): string { return q(getTicketsDatabaseSchema()); }
function verificationSchema(): string { return q(getVerificationDatabaseSchema()); }

function canOperate(member: GuildMember): boolean {
  return member.id === member.guild.ownerId || member.permissions.has(PermissionFlagsBits.Administrator) ||
    member.roles.cache.some((role) => role.name.trim().toUpperCase() === "OWNER");
}

async function handleCleanupStatus(interaction: ChatInputCommandInteraction): Promise<void> {
  const db=getDatabasePool(); const schema=mainSchema();
  const result=await db.query<any>(
    `SELECT COUNT(*) FILTER (WHERE enabled=TRUE)::INT AS enabled_count,
            COUNT(*)::INT AS total_count,
            MIN(next_run_at) FILTER (WHERE enabled=TRUE) AS next_run
     FROM ${schema}.cleanup_channels WHERE guild_id=$1`,[interaction.guildId]
  );
  const row=result.rows[0] ?? {};
  const next=row.next_run ? `<t:${Math.floor(new Date(row.next_run).getTime()/1000)}:R>` : "Sin programación";
  await interaction.reply({content:`**Limpieza VEXEN**\nCanales activos: **${row.enabled_count ?? 0}** / ${row.total_count ?? 0}\nPróxima limpieza: ${next}`,ephemeral:true});
}

async function handleCleanupRequest(interaction: ChatInputCommandInteraction): Promise<void> {
  await interaction.reply({
    content:"⚠️ Esto limpiará ahora todos los canales activos de Limpieza respetando mensajes fijados.",
    components:[new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`vexen_quick_cleanup:${interaction.user.id}`).setLabel("Confirmar limpieza").setEmoji("🧹").setStyle(ButtonStyle.Danger)
    )],ephemeral:true
  });
}

async function confirmCleanup(interaction: ButtonInteraction): Promise<void> {
  const expected=interaction.customId.split(":")[1];
  if (expected !== interaction.user.id || !interaction.inCachedGuild() || !canOperate(interaction.member)) {
    await interaction.reply({content:"❌ No puedes confirmar esta limpieza.",ephemeral:true}); return;
  }
  const db=getDatabasePool(); const schema=mainSchema();
  const channels=await db.query<{ channel_id:string }>(`SELECT channel_id::TEXT FROM ${schema}.cleanup_channels WHERE guild_id=$1 AND enabled=TRUE ORDER BY next_run_at ASC`,[interaction.guildId]);
  if (!channels.rowCount) { await interaction.update({content:"No hay canales activos configurados para Limpieza.",components:[]}); return; }
  for (const row of channels.rows) {
    await db.query(`INSERT INTO ${schema}.cleanup_actions (guild_id,actor_id,channel_id,source,operation,mode,preserve_pinned) VALUES ($1,$2,$3,'manual','delete','all',TRUE)`,[interaction.guildId,interaction.user.id,row.channel_id]);
  }
  await interaction.update({content:`✅ Limpieza enviada a **${channels.rowCount}** canal(es).`,components:[]});
}

async function handleMember(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.inCachedGuild()) return;
  const user=interaction.options.getUser("usuario",true);
  const member=await interaction.guild.members.fetch(user.id).catch(()=>null);
  if (!member) { await interaction.reply({content:"❌ El usuario no pertenece al servidor.",ephemeral:true}); return; }
  const roles=member.roles.cache.filter((role)=>role.id!==interaction.guildId).sort((a,b)=>b.position-a.position).map((role)=>role.toString());
  const joined=member.joinedTimestamp ? `<t:${Math.floor(member.joinedTimestamp/1000)}:F>` : "Sin datos";
  await interaction.reply({content:`**${member.displayName}** · ${member.user}\nID: \`${member.id}\`\nIngresó: ${joined}\nRoles: ${roles.join(", ") || "Ninguno"}`,ephemeral:true});
}

async function handleStatus(interaction: ChatInputCommandInteraction): Promise<void> {
  const db=getDatabasePool();
  const [tickets,verification,cleanup]=await Promise.all([
    db.query<any>(`SELECT COUNT(*)::INT AS count FROM ${ticketsSchema()}.tickets WHERE guild_id=$1 AND status='open'`,[interaction.guildId]),
    db.query<any>(`SELECT COUNT(*)::INT AS count FROM ${verificationSchema()}.events WHERE guild_id=$1 AND created_at>=CURRENT_DATE`,[interaction.guildId]),
    db.query<any>(`SELECT COUNT(*)::INT AS count FROM ${mainSchema()}.cleanup_actions WHERE guild_id=$1 AND status IN ('pending','processing')`,[interaction.guildId])
  ]);
  await interaction.reply({content:`**VEXEN · Estado**\nDiscord: 🟢 Online\nPostgreSQL: 🟢 Online\nComandos rápidos: **V${VEXEN_COMMAND_SURFACE_VERSION}**\nTickets abiertos: **${tickets.rows[0]?.count ?? 0}**\nVerificaciones hoy: **${verification.rows[0]?.count ?? 0}**\nLimpiezas pendientes: **${cleanup.rows[0]?.count ?? 0}**`,ephemeral:true});
}

export function startQuickCommands(client: Client, options: QuickOptions): () => void {
  const onInteraction=async(interaction:any)=>{
    if (!interaction.inGuild() || (options.mainGuildId && interaction.guildId!==options.mainGuildId)) return;
    if (interaction.isButton?.() && interaction.customId.startsWith("vexen_quick_cleanup:")) { await confirmCleanup(interaction); return; }
    if (!interaction.isChatInputCommand?.()) return;
    if (!interaction.inCachedGuild() || !canOperate(interaction.member)) { await interaction.reply({content:"❌ No tienes permiso para esta acción.",ephemeral:true}); return; }
    if (interaction.commandName==="limpieza") await handleCleanupStatus(interaction);
    else if (interaction.commandName==="limpiar") await handleCleanupRequest(interaction);
    else if (interaction.commandName==="miembro") await handleMember(interaction);
    else if (interaction.commandName==="estado") await handleStatus(interaction);
  };
  client.on(Events.InteractionCreate,onInteraction);
  // El registro se sincroniza de forma autoritativa desde commandSurface.ts.
  return ()=>client.off(Events.InteractionCreate,onInteraction);
}
