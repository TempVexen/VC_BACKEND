import type { FastifyInstance } from "fastify";

import {
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

import { environment } from "../config/environment.js";
import { authenticateControlSession } from "../services/controlSession.js";
import { hasControlPermission, type ControlPermission } from "../services/controlPermissions.js";
import {
  ensureControlEventHubStarted,
  isControlEventHubConnected,
  subscribeControlEventNotifications,
  stopControlEventHub,
  type ControlEventNotification
} from "../services/controlEventHub.js";

type EventTopic = "tickets" | "verification" | "administration" | "welcome" | "inbox" | "voice" | "discord";


function schemaIdentifier(): string {
  const schema = getDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

export async function controlEventRoutes(app: FastifyInstance): Promise<void> {
  app.get<{
    Querystring: {
      after?: string;
      topics?: string;
    };
  }>("/api/control/events", async (request, reply) => {
    const context = await authenticateControlSession(request.headers.authorization);
    if (!context) {
      return reply.code(403).send({ success: false, error: "CONTROL_ACCESS_REQUIRED" });
    }

    const after = /^\d+$/.test(String(request.query.after ?? "0"))
      ? String(request.query.after ?? "0")
      : "0";
    const allowedTopics = new Set<EventTopic>([
      "tickets","verification","administration","welcome","inbox","voice","discord"
    ]);
    const requested = String(request.query.topics ?? "tickets,verification,welcome,inbox,voice,discord")
      .split(",")
      .map((value) => value.trim())
      .filter((value): value is EventTopic => allowedTopics.has(value as EventTopic));
    const topics = new Set<EventTopic>(requested);
    if (topics.size === 0) {
      topics.add("tickets");
      topics.add("verification");
    }

    const topicPermissions: Record<EventTopic, ControlPermission[]> = {
      tickets: ["tickets.view"],
      verification: ["verification.view"],
      administration: ["administration.view"],
      welcome: ["welcome.view", "welcome.configure", "welcome.test"],
      inbox: ["inbox.view", "inbox.send", "inbox.history"],
      voice: ["voice.view", "voice.configure", "voice.manage"],
      discord: ["server.view", "members.view", "settings.channels", "voice.view", "voice.configure", "welcome.view", "welcome.configure"]
    };
    for (const topic of [...topics]) {
      const granted = await Promise.all(
        topicPermissions[topic].map((permission) => hasControlPermission(context, permission))
      );
      if (!granted.some(Boolean)) topics.delete(topic);
    }
    if (topics.size === 0) {
      return reply.code(403).send({
        success: false,
        error: "CONTROL_PERMISSION_REQUIRED",
        message: "Tu perfil no tiene acceso a los eventos solicitados."
      });
    }

    reply.hijack();
    reply.raw.statusCode = 200;
    reply.raw.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    reply.raw.setHeader("Cache-Control", "no-cache, no-transform");
    reply.raw.setHeader("Connection", "keep-alive");
    reply.raw.setHeader("X-Accel-Buffering", "no");
    reply.raw.flushHeaders?.();

    const database = getDatabasePool();
    const schema = schemaIdentifier();
    let cursor = BigInt(after);
    if (cursor === 0n) {
      const latest = await database.query<{ id: string }>(
        `
          SELECT COALESCE(MAX(id), 0)::TEXT AS id
          FROM ${schema}.control_events
          WHERE guild_id = $1
            AND topic = ANY($2::TEXT[])
        `,
        [environment.mainGuildId, [...topics]]
      );
      cursor = BigInt(latest.rows[0]?.id ?? "0");
    }

    let closed = false;
    let queuedWakeup = false;
    let wake: (() => void) | null = null;
    let lastHeartbeat = 0;

    const notificationHandler = (notification: ControlEventNotification) => {
      if (notification.channel !== "vexen_control_events") return;
      if (notification.payload) {
        try {
          const data = JSON.parse(notification.payload) as { guildId?: string; topic?: string };
          if (data.guildId && data.guildId !== environment.mainGuildId) return;
          if (data.topic && !topics.has(data.topic as EventTopic)) return;
        } catch {
          // Una notificación inválida solo actúa como wakeup genérico.
        }
      }
      queuedWakeup = true;
      if (wake) wake();
    };

    const unsubscribe = subscribeControlEventNotifications(notificationHandler);
    const listenerReady = await ensureControlEventHubStarted();
    const transport = listenerReady
      ? "postgres-listen-notify"
      : "polling-fallback";

    const markClosed = () => {
      closed = true;
      if (wake) wake();
    };

    request.raw.on("aborted", markClosed);
    reply.raw.on("close", markClosed);

    const waitForWakeup = async (timeoutMs: number): Promise<void> => {
      if (queuedWakeup) {
        queuedWakeup = false;
        return;
      }
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          wake = null;
          clearTimeout(timer);
          queuedWakeup = false;
          resolve();
        };
        wake = finish;
        const timer = setTimeout(finish, timeoutMs);
      });
    };

    reply.raw.write("retry: 1200\n");
    reply.raw.write(`event: ready\ndata: ${JSON.stringify({ after: cursor.toString(), transport, fallbackMs: 3000 })}\n\n`);

    try {
      while (!closed && !reply.raw.destroyed) {
        try {
          const result = await database.query<{
            id: string;
            topic: EventTopic;
            entity_id: string | null;
            event_type: string;
            payload: Record<string, unknown>;
            created_at: Date | string;
          }>(
            `
              SELECT id::TEXT, topic, entity_id, event_type, payload, created_at
              FROM ${schema}.control_events
              WHERE guild_id = $1
                AND id > $2
                AND topic = ANY($3::TEXT[])
              ORDER BY id ASC
              LIMIT 200
            `,
            [environment.mainGuildId, cursor.toString(), [...topics]]
          );

          for (const row of result.rows) {
            cursor = BigInt(row.id);
            reply.raw.write(`id: ${row.id}\nevent: update\ndata: ${JSON.stringify({
              id: row.id,
              topic: row.topic,
              entityId: row.entity_id,
              eventType: row.event_type,
              payload: row.payload,
              createdAt: row.created_at
            })}\n\n`);
          }

          if (Date.now() - lastHeartbeat >= 10_000) {
            reply.raw.write(`: heartbeat ${Date.now()}\n\n`);
            lastHeartbeat = Date.now();
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          reply.raw.write(`event: error\ndata: ${JSON.stringify({ message })}\n\n`);
        }

        await waitForWakeup(isControlEventHubConnected() ? 3_000 : 1_200);
      }
    } finally {
      unsubscribe();
      request.raw.removeListener("aborted", markClosed);
      reply.raw.removeListener("close", markClosed);
      if (!reply.raw.writableEnded) reply.raw.end();
    }
  });

  app.addHook("onClose", async () => {
    await stopControlEventHub();
  });
}
