import {
  createDatabaseListenerClient,
  getDatabasePoolStats
} from "@vexmod/database";

export type ControlEventNotification = {
  channel?: string;
  payload?: string;
};

type NotificationSubscriber = (
  notification: ControlEventNotification
) => void;

type ListenerClient = Awaited<
  ReturnType<typeof createDatabaseListenerClient>
>;

const subscribers = new Set<NotificationSubscriber>();

let listener: ListenerClient | null = null;
let startPromise: Promise<boolean> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let stopped = false;

function poolSummary(): string {
  try {
    const stats = getDatabasePoolStats();
    return `pool total=${stats.totalCount} idle=${stats.idleCount} waiting=${stats.waitingCount}`;
  } catch {
    return "pool no-inicializado";
  }
}

function dispatchNotification(
  notification: ControlEventNotification
): void {
  for (const subscriber of subscribers) {
    try {
      subscriber(notification);
    } catch (error) {
      console.warn(
        "[VEXEN REALTIME] Un suscriptor SSE rechazó una notificación:",
        error
      );
    }
  }
}

function clearReconnectTimer(): void {
  if (!reconnectTimer) {
    return;
  }

  clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

function scheduleReconnect(): void {
  if (stopped || reconnectTimer || listener || startPromise) {
    return;
  }

  reconnectAttempt += 1;
  const delayMs = Math.min(
    30_000,
    1_000 * 2 ** Math.min(reconnectAttempt - 1, 5)
  );

  console.warn(
    `[VEXEN REALTIME] LISTEN/NOTIFY se reconectará en ${delayMs} ms · ${poolSummary()}`
  );

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void ensureControlEventHubStarted();
  }, delayMs);
}

async function connectListener(): Promise<boolean> {
  if (listener) {
    return true;
  }

  if (startPromise) {
    return startPromise;
  }

  startPromise = (async () => {
    let client: ListenerClient | null = null;

    try {
      client = await createDatabaseListenerClient();

      await client.query(
        "LISTEN vexen_control_events"
      );

      if (stopped) {
        await client.end().catch(() => undefined);
        return false;
      }

      const activeClient = client;
      let failed = false;

      const handleFailure = (error?: unknown) => {
        if (failed) {
          return;
        }

        failed = true;

        if (listener === activeClient) {
          listener = null;
        }

        activeClient.removeListener(
          "notification",
          dispatchNotification
        );

        if (error) {
          console.error(
            `[VEXEN REALTIME] Conexión PostgreSQL dedicada perdida · ${poolSummary()}`,
            error
          );
        } else {
          console.warn(
            `[VEXEN REALTIME] Conexión PostgreSQL dedicada cerrada · ${poolSummary()}`
          );
        }

        void activeClient.end().catch(() => undefined);

        if (!stopped) {
          scheduleReconnect();
        }
      };

      activeClient.on(
        "notification",
        dispatchNotification
      );
      activeClient.once(
        "error",
        handleFailure
      );
      activeClient.once(
        "end",
        () => handleFailure()
      );

      listener = activeClient;
      reconnectAttempt = 0;
      clearReconnectTimer();

      console.log(
        `[VEXEN REALTIME] Listener PostgreSQL compartido activo · ${poolSummary()}`
      );

      return true;
    } catch (error) {
      if (client) {
        await client.end().catch(() => undefined);
      }

      console.warn(
        `[VEXEN REALTIME] No se pudo iniciar LISTEN/NOTIFY compartido; SSE seguirá con polling fallback · ${poolSummary()}`,
        error
      );

      return false;
    }
  })().finally(() => {
    startPromise = null;

    if (!listener && !stopped) {
      scheduleReconnect();
    }
  });

  return startPromise;
}

export async function ensureControlEventHubStarted(): Promise<boolean> {
  if (stopped) {
    stopped = false;
  }

  return connectListener();
}

export function isControlEventHubConnected(): boolean {
  return listener !== null;
}

export function subscribeControlEventNotifications(
  subscriber: NotificationSubscriber
): () => void {
  subscribers.add(subscriber);

  return () => {
    subscribers.delete(subscriber);
  };
}

export async function stopControlEventHub(): Promise<void> {
  stopped = true;
  clearReconnectTimer();

  const activeListener = listener;
  listener = null;

  if (!activeListener) {
    return;
  }

  activeListener.removeListener(
    "notification",
    dispatchNotification
  );

  await activeListener
    .query("UNLISTEN vexen_control_events")
    .catch(() => undefined);

  await activeListener
    .end()
    .catch(() => undefined);
}
