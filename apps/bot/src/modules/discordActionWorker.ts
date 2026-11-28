import type { Client, GuildMember } from "discord.js";

import {
  addAuditLog,
  addControlEvent,
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

import { buildMessagePayload, type StoredMessage } from "./messagePayload.js";
import { sendPublicWelcome, sendWelcomeDm } from "./welcomeSystem.js";
import {
  adminCloseVoice,
  adminTransferVoice,
  adminUpdateVoice,
  publishVoicePanel,
  syncVoiceInfrastructure
} from "./temporaryVoiceSystem.js";

type ActionRow = {
  id: string;
  guild_id: string;
  bot_client_id: string | null;
  actor_id: string | null;
  action_type: string;
  target_user_id: string | null;
  channel_id: string | null;
  payload: Record<string, unknown>;
};

function schemaIdentifier(): string {
  return `"${getDatabaseSchema().replaceAll('"', '""')}"`;
}


async function connectActionListener(database: ReturnType<typeof getDatabasePool>) {
  return database.connect();
}

type ActionListener = Awaited<ReturnType<typeof connectActionListener>>;

function topicFor(actionType: string): "welcome" | "inbox" | "voice" | "discord" {
  if (actionType.startsWith("welcome_")) return "welcome";
  if (actionType.startsWith("inbox_")) return "inbox";
  if (actionType.startsWith("voice_")) return "voice";
  return "discord";
}

async function execute(client: Client, action: ActionRow): Promise<Record<string, unknown>> {
  const guild = client.guilds.cache.get(action.guild_id) ?? await client.guilds.fetch(action.guild_id);

  if (action.action_type === "inbox_send") {
    if (!action.target_user_id) throw new Error("La acción Inbox no contiene destinatario.");
    const user = await client.users.fetch(action.target_user_id);
    const message = {
      type: action.payload.messageType === "text" ? "text" : "embed",
      content: typeof action.payload.content === "string" ? action.payload.content : "",
      embed: typeof action.payload.embed === "object" && action.payload.embed !== null ? action.payload.embed as Record<string, unknown> : {}
    } as StoredMessage;
    const guildMember = await guild.members.fetch(action.target_user_id).catch(() => null);
    const variables = {
      mention: `<@${user.id}>`,
      username: user.username,
      display_name: guildMember?.displayName ?? user.displayName ?? user.username,
      server: guild.name,
      members: guild.memberCount,
      avatar: user.displayAvatarURL({ size: 512 })
    };
    await user.send(buildMessagePayload(message, variables));
    return { delivered: true, userId: user.id };
  }

  if (action.action_type === "welcome_test_public") {
    const memberId = action.target_user_id ?? action.actor_id;
    if (!memberId) throw new Error("No hay un miembro disponible para la vista previa de bienvenida.");
    const member = await guild.members.fetch(memberId);
    const result = await sendPublicWelcome(guild, member, [...member.roles.cache.keys()], true);
    if (!result.sent) throw new Error(`No se pudo enviar la bienvenida pública: ${result.reason ?? "sin detalle"}.`);
    return { delivered: true, kind: "public", userId: member.id };
  }

  if (action.action_type === "welcome_test_dm") {
    if (!action.target_user_id) throw new Error("Selecciona un miembro para probar el Inbox de bienvenida.");
    const member = await guild.members.fetch(action.target_user_id);
    const result = await sendWelcomeDm(member, [...member.roles.cache.keys()], true);
    if (!result.sent) throw new Error(`No se pudo enviar el Inbox de bienvenida: ${result.reason ?? "sin detalle"}.`);
    return { delivered: true, kind: "dm", userId: member.id };
  }

  if (action.action_type === "voice_sync_infrastructure") {
    return syncVoiceInfrastructure(guild, action.actor_id);
  }
  if (action.action_type === "voice_publish_panel") {
    return publishVoicePanel(guild, action.actor_id);
  }
  if (action.action_type === "voice_admin_close") {
    if (!action.channel_id || !action.actor_id) throw new Error("La acción de cierre no contiene canal/actor.");
    return adminCloseVoice(guild, action.channel_id, action.actor_id);
  }
  if (action.action_type === "voice_admin_transfer") {
    if (!action.channel_id || !action.target_user_id || !action.actor_id) throw new Error("La transferencia no contiene todos los datos requeridos.");
    return adminTransferVoice(guild, action.channel_id, action.target_user_id, action.actor_id);
  }
  if (action.action_type === "voice_admin_update") {
    if (!action.channel_id || !action.actor_id) throw new Error("La actualización no contiene canal/actor.");
    return adminUpdateVoice(guild, action.channel_id, action.payload, action.actor_id);
  }

  throw new Error(`Acción Discord no compatible: ${action.action_type}`);
}

export function startDiscordActionWorker(client: Client, options: { mainGuildId: string | null; fallbackIntervalMs?: number }): () => void {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  let stopped = false;
  let running = false;
  let queuedWakeup = true;
  let timer: NodeJS.Timeout | null = null;
  let listener: ActionListener | null = null;

  const processPending = async () => {
    if (stopped || running || !client.isReady() || !client.user || !options.mainGuildId) return;
    running = true;
    try {
      const result = await database.query<ActionRow>(
        `
          SELECT id::TEXT,guild_id::TEXT,bot_client_id::TEXT,actor_id::TEXT,
                 action_type,target_user_id::TEXT,channel_id::TEXT,payload
          FROM ${schema}.discord_actions
          WHERE guild_id=$1
            AND status='pending'
            AND (bot_client_id IS NULL OR bot_client_id=$2)
          ORDER BY created_at ASC,id ASC
          LIMIT 25
        `,
        [options.mainGuildId, client.user.id]
      );
      for (const action of result.rows) {
        const claim = await database.query(
          `UPDATE ${schema}.discord_actions SET status='processing',started_at=NOW(),updated_at=NOW() WHERE id=$1 AND status='pending' AND (bot_client_id IS NULL OR bot_client_id=$2)`,
          [action.id, client.user.id]
        );
        if ((claim.rowCount ?? 0) === 0) continue;
        const topic = topicFor(action.action_type);
        try {
          const actionResult = await execute(client, action);
          await database.query(
            `UPDATE ${schema}.discord_actions SET status='completed',result=$2::jsonb,error_message=NULL,completed_at=NOW(),updated_at=NOW() WHERE id=$1`,
            [action.id, JSON.stringify(actionResult)]
          );
          await addAuditLog({ guildId: action.guild_id, actorId: action.actor_id, action: `${action.action_type}_completed`, targetType: action.channel_id ? "channel" : "member", targetId: action.channel_id ?? action.target_user_id ?? action.id, metadata: { actionId: action.id } });
          await addControlEvent({ guildId: action.guild_id, topic, entityId: action.channel_id ?? action.target_user_id ?? action.id, eventType: "action_completed", payload: { actionId: action.id, actionType: action.action_type, result: actionResult } });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          await database.query(
            `UPDATE ${schema}.discord_actions SET status='failed',error_message=$2,completed_at=NOW(),updated_at=NOW() WHERE id=$1`,
            [action.id, message.slice(0, 2000)]
          );
          await addAuditLog({ guildId: action.guild_id, actorId: action.actor_id, action: `${action.action_type}_failed`, targetType: action.channel_id ? "channel" : "member", targetId: action.channel_id ?? action.target_user_id ?? action.id, metadata: { actionId: action.id, message } });
          await addControlEvent({ guildId: action.guild_id, topic, entityId: action.channel_id ?? action.target_user_id ?? action.id, eventType: "action_failed", payload: { actionId: action.id, actionType: action.action_type, message } });
        }
      }
    } finally {
      running = false;
    }
  };

  const wake = () => {
    if (stopped) return;
    queuedWakeup = true;
    queueMicrotask(() => {
      if (!queuedWakeup || stopped) return;
      queuedWakeup = false;
      void processPending().catch((error) => console.error("[VEXEN ACTIONS] Worker:", error));
    });
  };

  void (async () => {
    try {
      const connectedListener = await connectActionListener(database);
      listener = connectedListener;
      connectedListener.on("notification", (notification) => {
        if (notification.channel !== "vexen_discord_actions") return;
        if (notification.payload && client.user) {
          try {
            const data = JSON.parse(notification.payload) as { guildId?: string; botClientId?: string };
            if (data.guildId && options.mainGuildId && data.guildId !== options.mainGuildId) return;
            if (data.botClientId && data.botClientId !== client.user.id) return;
          } catch {}
        }
        wake();
      });
      await connectedListener.query("LISTEN vexen_discord_actions");
    } catch (error) {
      console.warn("[VEXEN ACTIONS] LISTEN/NOTIFY no disponible; se mantiene fallback:", error);
    }
    wake();
  })();

  timer = setInterval(wake, Math.max(1000, options.fallbackIntervalMs ?? 3000));

  return () => {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
    const activeListener = listener;
    listener = null;
    if (activeListener) {
      void activeListener.query("UNLISTEN vexen_discord_actions")
        .catch(() => undefined)
        .finally(() => activeListener.release());
    }
  };
}
