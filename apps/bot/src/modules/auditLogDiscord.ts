import {
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  type Client,
  type NewsChannel,
  type TextChannel
} from "discord.js";

import {
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

type DispatchSource =
  | "audit"
  | "member_action"
  | "embed_action";

type WorkerOptions = {
  mainGuildId: string | null;
  intervalMs?: number;
};

type DispatchRecord = {
  id: string;
  source: DispatchSource;
  guildId: string;
  actorId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown>;
  status: "completed" | "failed";
  errorMessage: string | null;
  createdAt: Date | string;
  cleanupBatchKey?: string | null;
  cleanupManualActionId?: string | null;
};

type CleanupBatchKind =
  | "automatic"
  | "manual";

type CleanupBatchAction = {
  id: string;
  channelId: string;
  status: string;
  scannedCount: number;
  deletedCount: number;
  errorMessage: string | null;
  createdAt: Date | string;
  startedAt: Date | string | null;
  completedAt: Date | string | null;
};

type CleanupBatchState = {
  key: string;
  kind: CleanupBatchKind;
  actorId: string | null;
  actions: CleanupBatchAction[];
  complete: boolean;
  auditComplete: boolean;
  quiet: boolean;
};

const SOURCES:
  DispatchSource[] = [
    "audit",
    "member_action",
    "embed_action"
  ];

function schemaIdentifier(): string {
  const schema =
    getDatabaseSchema();

  return `"${schema.replaceAll('"', '""')}"`;
}

function warningThrottler() {
  let lastKey = "";
  let lastAt = 0;

  return (
    key: string,
    message: string
  ): void => {
    const now =
      Date.now();

    if (
      key === lastKey &&
      now - lastAt <
        60_000
    ) {
      return;
    }

    lastKey = key;
    lastAt = now;

    console.warn(
      message
    );
  };
}

const warnOnce =
  warningThrottler();

function humanAction(
  action: string
): string {
  const labels:
    Record<string, string> = {
      member_role_add:
        "Rol añadido a un miembro",
      member_role_remove:
        "Rol retirado de un miembro",
      member_timeout:
        "Timeout aplicado",
      member_timeout_remove:
        "Timeout retirado",
      member_kick:
        "Miembro expulsado",
      member_ban:
        "Miembro baneado",
      member_unban:
        "Miembro desbaneado",
      member_warn:
        "Advertencia registrada",

      embed_publish:
        "Embed publicado",

      role_panel_created:
        "Panel de roles creado",
      role_panel_updated:
        "Panel de roles actualizado",
      role_panel_published:
        "Panel de roles publicado",
      role_panel_deactivated:
        "Panel de roles desactivado",
      role_panel_disabled:
        "Panel de roles desactivado",
      role_panel_deleted:
        "Plantilla de roles eliminada",
      role_panel_option_added:
        "Rol añadido a un panel",

      self_role_added:
        "Rol autoasignado",
      self_role_removed:
        "Rol retirado por el miembro",

      autorole_created:
        "Autorol añadido",
      autorole_deleted:
        "Autorol eliminado",

      linked_channel_updated:
        "Canal vinculado actualizado",
      linked_channel_deleted:
        "Canal vinculado eliminado",

      cleanup_channels_configured:
        "Canales de limpieza configurados",
      cleanup_channels_updated:
        "Programación de limpieza actualizada",
      cleanup_channels_removed:
        "Canales retirados de limpieza",
      cleanup_requested:
        "Limpieza manual solicitada",
      cleanup_preview_requested:
        "Vista previa de limpieza solicitada",
      cleanup_completed:
        "Limpieza completada",
      cleanup_preview_completed:
        "Vista previa de limpieza completada",
      cleanup_failed:
        "Limpieza fallida"
    };

  return (
    labels[action] ??
    action
      .replaceAll(
        "_",
        " "
      )
      .replace(
        /\b\w/g,
        (letter) =>
          letter.toUpperCase()
      )
  );
}

function sourceLabel(
  source: DispatchSource
): string {
  if (
    source ===
    "member_action"
  ) {
    return "Moderación";
  }

  if (
    source ===
    "embed_action"
  ) {
    return "Embeds";
  }

  return "Auditoría";
}

function targetLabel(
  record: DispatchRecord
): string | null {
  const id =
    record.targetId;

  if (!id) {
    return null;
  }

  if (
    record.targetType ===
      "member" ||
    record.targetType ===
      "user"
  ) {
    return `<@${id}>`;
  }

  if (
    record.targetType ===
    "role"
  ) {
    return `<@&${id}>`;
  }

  if (
    record.targetType ===
    "channel"
  ) {
    return `<#${id}>`;
  }

  if (
    record.targetType ===
    "role_panel"
  ) {
    return `Panel #${id}`;
  }

  return `${
    record.targetType ??
    "objetivo"
  }: ${id}`;
}

function scalarValue(
  value: unknown
): string | null {
  if (
    typeof value ===
    "string"
  ) {
    return value;
  }

  if (
    typeof value ===
      "number" ||
    typeof value ===
      "boolean"
  ) {
    return String(
      value
    );
  }

  return null;
}

function formatMetadata(
  metadata:
    Record<string, unknown>
): string | null {
  const preferred = [
    ["reason", "Motivo"],
    ["roleName", "Rol"],
    ["title", "Título"],
    ["panelId", "Panel"],
    ["messageId", "Mensaje"],
    ["channelId", "Canal"],
    ["durationMs", "Duración ms"],
    [
      "deleteMessageSeconds",
      "Mensajes eliminados (s)"
    ],
    ["deletedCount", "Mensajes eliminados"],
    ["scannedCount", "Mensajes encontrados"],
    ["mode", "Modo"],
    ["channelCount", "Canales"]
  ] as const;

  const lines:
    string[] = [];

  const used =
    new Set<string>();

  for (
    const [key, label]
    of preferred
  ) {
    const value =
      scalarValue(
        metadata[key]
      );

    if (!value) {
      continue;
    }

    used.add(key);

    lines.push(
      `**${label}:** ${value}`
    );

    if (
      lines.length >= 5
    ) {
      break;
    }
  }

  if (
    lines.length < 5
  ) {
    for (
      const [
        key,
        rawValue
      ] of Object.entries(
        metadata
      )
    ) {
      if (
        used.has(key)
      ) {
        continue;
      }

      const value =
        scalarValue(
          rawValue
        );

      if (!value) {
        continue;
      }

      lines.push(
        `**${key}:** ${value}`
      );

      if (
        lines.length >= 5
      ) {
        break;
      }
    }
  }

  if (
    lines.length === 0
  ) {
    return null;
  }

  return lines
    .join("\n")
    .slice(
      0,
      1000
    );
}

const AUTOMATIC_CLEANUP_BATCH_SUMMARY_V1 = true;
const MANUAL_CLEANUP_BATCH_SUMMARY_V1 = true;
const MANUAL_CLEANUP_SEQUENCE_GAP_MS = 15_000;
const MANUAL_CLEANUP_QUIET_MS = 12_000;
const MANUAL_CLEANUP_SEARCH_WINDOW_MS = 120_000;

function isAutomaticCleanupRecord(
  record: DispatchRecord
): boolean {
  return (
    AUTOMATIC_CLEANUP_BATCH_SUMMARY_V1 &&
    record.source === "audit" &&
    (
      record.action === "cleanup_completed" ||
      record.action === "cleanup_failed"
    ) &&
    record.metadata.source === "automatic" &&
    Boolean(record.cleanupBatchKey)
  );
}

function isManualCleanupRecord(
  record: DispatchRecord
): boolean {
  return (
    MANUAL_CLEANUP_BATCH_SUMMARY_V1 &&
    record.source === "audit" &&
    (
      record.action === "cleanup_completed" ||
      record.action === "cleanup_failed"
    ) &&
    record.metadata.source === "manual" &&
    Boolean(record.cleanupManualActionId)
  );
}

function cleanupInteger(value: number): string {
  return new Intl.NumberFormat("es-CO").format(
    Math.max(0, Math.trunc(value))
  );
}

function cleanupDuration(milliseconds: number): string {
  const safe = Math.max(0, milliseconds);

  if (safe < 60_000) {
    return `${(safe / 1000).toFixed(1)} s`;
  }

  const totalSeconds = Math.round(safe / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return `${minutes} min ${seconds} s`;
}

function cleanupLineList(
  lines: string[],
  hiddenLabel: string,
  limit = 1024
): string {
  const visible: string[] = [];
  let used = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const remaining = lines.length - index - 1;
    const suffix = remaining > 0
      ? `\n… +${remaining} ${hiddenLabel}`
      : "";
    const nextLength = used + line.length + (visible.length > 0 ? 1 : 0);

    if (nextLength + suffix.length > limit) {
      break;
    }

    visible.push(line);
    used = nextLength;
  }

  const hidden = lines.length - visible.length;
  if (hidden > 0) {
    visible.push(`… +${hidden} ${hiddenLabel}`);
  }

  return visible.join("\n").slice(0, limit);
}

async function fetchCleanupBatchState(
  guildId: string,
  batchKey: string
): Promise<CleanupBatchState> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const result = await database.query(
    `
      SELECT
        id,
        channel_id,
        status,
        scanned_count,
        deleted_count,
        error_message,
        created_at,
        started_at,
        completed_at
      FROM ${schema}.cleanup_actions
      WHERE guild_id = $1
        AND source = 'automatic'
        AND operation = 'delete'
        AND created_at = $2::timestamptz
      ORDER BY id ASC
    `,
    [guildId, batchKey]
  );

  const actions = result.rows.map(
    (row) => ({
      id: String(row.id),
      channelId: String(row.channel_id),
      status: String(row.status),
      scannedCount: Number(row.scanned_count ?? 0),
      deletedCount: Number(row.deleted_count ?? 0),
      errorMessage: row.error_message ? String(row.error_message) : null,
      createdAt: row.created_at,
      startedAt: row.started_at,
      completedAt: row.completed_at
    }) satisfies CleanupBatchAction
  );

  const auditResult = await database.query<{ audit_count: string }>(
    `
      SELECT
        COUNT(DISTINCT audit.id)::TEXT
          AS audit_count
      FROM ${schema}.audit_logs AS audit
      WHERE audit.guild_id = $1
        AND audit.action IN (
          'cleanup_completed',
          'cleanup_failed'
        )
        AND audit.target_type = 'channel'
        AND audit.metadata->>'source' = 'automatic'
        AND EXISTS (
          SELECT 1
          FROM ${schema}.cleanup_actions AS action
          WHERE action.guild_id = audit.guild_id
            AND action.created_at = $2::timestamptz
            AND action.source = 'automatic'
            AND action.operation = 'delete'
            AND action.channel_id::TEXT = audit.target_id
            AND action.completed_at IS NOT NULL
            AND ABS(
              EXTRACT(
                EPOCH FROM (
                  action.completed_at - audit.created_at
                )
              )
            ) <= 300
        )
    `,
    [guildId, batchKey]
  );
  const auditCount = Number(
    auditResult.rows[0]?.audit_count ?? 0
  );

  return {
    key: batchKey,
    kind: "automatic",
    actorId: null,
    actions,
    complete:
      actions.length > 0 &&
      actions.every((action) =>
        action.status === "completed" ||
        action.status === "failed"
      ),
    auditComplete:
      actions.length > 0 &&
      auditCount >= actions.length,
    quiet: true
  };
}


async function fetchManualCleanupBatchState(
  guildId: string,
  seedActionId: string
): Promise<CleanupBatchState> {
  const database = getDatabasePool();
  const schema = schemaIdentifier();

  const seedResult = await database.query(
    `
      SELECT
        id,
        actor_id,
        created_at
      FROM ${schema}.cleanup_actions
      WHERE guild_id = $1
        AND id = $2::bigint
        AND source = 'manual'
        AND operation = 'delete'
      LIMIT 1
    `,
    [guildId, seedActionId]
  );

  const seed = seedResult.rows[0];
  if (!seed) {
    return {
      key: `manual:missing:${seedActionId}`,
      kind: "manual",
      actorId: null,
      actions: [],
      complete: false,
      auditComplete: false,
      quiet: false
    };
  }

  const actorId = seed.actor_id
    ? String(seed.actor_id)
    : null;
  const seedCreatedAt = new Date(seed.created_at);

  const candidateResult = await database.query(
    `
      SELECT
        id,
        channel_id,
        status,
        scanned_count,
        deleted_count,
        error_message,
        created_at,
        started_at,
        completed_at
      FROM ${schema}.cleanup_actions
      WHERE guild_id = $1
        AND source = 'manual'
        AND operation = 'delete'
        AND actor_id IS NOT DISTINCT FROM $2::bigint
        AND created_at BETWEEN
          $3::timestamptz - ($4::integer * INTERVAL '1 millisecond')
          AND
          $3::timestamptz + ($4::integer * INTERVAL '1 millisecond')
      ORDER BY created_at ASC, id ASC
    `,
    [
      guildId,
      actorId,
      seedCreatedAt.toISOString(),
      MANUAL_CLEANUP_SEARCH_WINDOW_MS
    ]
  );

  const candidates = candidateResult.rows.map(
    (row) => ({
      id: String(row.id),
      channelId: String(row.channel_id),
      status: String(row.status),
      scannedCount: Number(row.scanned_count ?? 0),
      deletedCount: Number(row.deleted_count ?? 0),
      errorMessage: row.error_message ? String(row.error_message) : null,
      createdAt: row.created_at,
      startedAt: row.started_at,
      completedAt: row.completed_at
    }) satisfies CleanupBatchAction
  );

  const seedIndex = candidates.findIndex(
    (action) => action.id === seedActionId
  );
  if (seedIndex < 0) {
    return {
      key: `manual:missing:${seedActionId}`,
      kind: "manual",
      actorId,
      actions: [],
      complete: false,
      auditComplete: false,
      quiet: false
    };
  }

  const createdTimes = candidates.map(
    (action) => new Date(action.createdAt).getTime()
  );

  let startIndex = seedIndex;
  while (startIndex > 0) {
    const current = createdTimes[startIndex];
    const previous = createdTimes[startIndex - 1];

    if (
      current === undefined ||
      previous === undefined ||
      !Number.isFinite(current) ||
      !Number.isFinite(previous) ||
      current - previous > MANUAL_CLEANUP_SEQUENCE_GAP_MS
    ) {
      break;
    }

    startIndex -= 1;
  }

  let endIndex = seedIndex;
  while (endIndex < candidates.length - 1) {
    const current = createdTimes[endIndex];
    const next = createdTimes[endIndex + 1];

    if (
      current === undefined ||
      next === undefined ||
      !Number.isFinite(current) ||
      !Number.isFinite(next) ||
      next - current > MANUAL_CLEANUP_SEQUENCE_GAP_MS
    ) {
      break;
    }

    endIndex += 1;
  }

  const actions = candidates.slice(
    startIndex,
    endIndex + 1
  );
  const first = actions[0];
  const actionIds = actions.map(
    (action) => action.id
  );

  const auditResult = actionIds.length > 0
    ? await database.query<{ audit_count: string }>(
        `
          SELECT
            COUNT(DISTINCT audit.id)::TEXT
              AS audit_count
          FROM ${schema}.audit_logs AS audit
          WHERE audit.guild_id = $1
            AND audit.action IN (
              'cleanup_completed',
              'cleanup_failed'
            )
            AND audit.target_type = 'channel'
            AND audit.metadata->>'source' = 'manual'
            AND audit.actor_id IS NOT DISTINCT FROM $2::bigint
            AND EXISTS (
              SELECT 1
              FROM ${schema}.cleanup_actions AS action
              WHERE action.id = ANY($3::bigint[])
                AND action.guild_id = audit.guild_id
                AND action.channel_id::TEXT = audit.target_id
                AND action.completed_at IS NOT NULL
                AND ABS(
                  EXTRACT(
                    EPOCH FROM (
                      action.completed_at - audit.created_at
                    )
                  )
                ) <= 300
            )
        `,
        [guildId, actorId, actionIds]
      )
    : { rows: [] as { audit_count: string }[] };

  const auditCount = Number(
    auditResult.rows[0]?.audit_count ?? 0
  );
  const latestCreatedAt = actions.reduce(
    (latest, action) => {
      const value = new Date(action.createdAt).getTime();
      return Number.isFinite(value)
        ? Math.max(latest, value)
        : latest;
    },
    0
  );

  return {
    key: `manual:${actorId ?? "system"}:${first?.id ?? seedActionId}`,
    kind: "manual",
    actorId,
    actions,
    complete:
      actions.length > 0 &&
      actions.every((action) =>
        action.status === "completed" ||
        action.status === "failed"
      ),
    auditComplete:
      actions.length > 0 &&
      auditCount >= actions.length,
    quiet:
      actions.length > 0 &&
      latestCreatedAt > 0 &&
      Date.now() - latestCreatedAt >= MANUAL_CLEANUP_QUIET_MS
  };
}

async function sendCleanupBatchSummary(
  channel: TextChannel | NewsChannel,
  batch: CleanupBatchState
): Promise<void> {
  const successful = batch.actions.filter(
    (action) => action.status === "completed"
  );
  const failed = batch.actions.filter(
    (action) => action.status === "failed"
  );
  const active = successful
    .filter((action) => action.deletedCount > 0)
    .sort((a, b) => b.deletedCount - a.deletedCount);
  const noActivityCount = successful.filter(
    (action) => action.deletedCount === 0
  ).length;
  const deletedCount = batch.actions.reduce(
    (total, action) => total + Math.max(0, action.deletedCount),
    0
  );

  const statusLabel = failed.length === 0
    ? "🟢 Todo correcto"
    : successful.length > 0
      ? "🟡 Completado con errores parciales"
      : "🔴 Falló la tanda";
  const color = failed.length === 0
    ? 0x57f287
    : successful.length > 0
      ? 0xfee75c
      : 0xed4245;

  const createdTimes = batch.actions
    .map((action) => new Date(action.createdAt).getTime())
    .filter((value) => Number.isFinite(value));
  const createdAt = createdTimes.length > 0
    ? Math.min(...createdTimes)
    : Date.now();
  const batchTimestamp = Math.floor(
    createdAt / 1000
  );
  const completedTimes = batch.actions
    .map((action) => action.completedAt ? new Date(action.completedAt).getTime() : NaN)
    .filter((value) => Number.isFinite(value));
  const startedTimes = batch.actions
    .map((action) => action.startedAt ? new Date(action.startedAt).getTime() : NaN)
    .filter((value) => Number.isFinite(value));
  const startedAt = startedTimes.length > 0
    ? Math.min(...startedTimes)
    : createdAt;
  const completedAt = completedTimes.length > 0
    ? Math.max(...completedTimes)
    : startedAt;
  const manual = batch.kind === "manual";
  const headingLines = manual
    ? [
        `**Inicio:** <t:${batchTimestamp}:t>`,
        ...(batch.actorId
          ? [`**Ejecutado por:** <@${batch.actorId}>`]
          : []),
        `**Estado:** ${statusLabel}`
      ]
    : [
        `**Hora de ejecución:** <t:${batchTimestamp}:t>`,
        `**Estado:** ${statusLabel}`
      ];

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(
      manual
        ? "🧹 Limpieza manual · Resumen"
        : "🧹 Limpieza programada"
    )
    .setDescription(
      [
        ...headingLines,
        "",
        `**${cleanupInteger(batch.actions.length)}** limpiezas`,
        `**${cleanupInteger(deletedCount)}** mensajes eliminados`,
        `**${cleanupInteger(successful.length)}** correctas · **${cleanupInteger(failed.length)}** ${failed.length === 1 ? "error" : "errores"}`
      ].join("\n")
    )
    .setFooter({
      text: manual
        ? `VEXEN Control · Limpieza manual · ${batch.actions.length} canales`
        : `VEXEN Control · Limpieza programada · ${batch.actions.length} canales`
    })
    .setTimestamp(new Date(completedAt));

  if (active.length > 0) {
    const activityLines = active.map(
      (action) =>
        `<#${action.channelId}> — **${cleanupInteger(action.deletedCount)}**`
    );

    embed.addFields({
      name: "Mayor actividad",
      value: cleanupLineList(activityLines, "canales con actividad"),
      inline: false
    });
  }

  if (noActivityCount > 0) {
    embed.addFields({
      name: "Sin actividad",
      value:
        `${cleanupInteger(noActivityCount)} ${noActivityCount === 1 ? "limpieza no encontró" : "limpiezas no encontraron"} mensajes para eliminar.`,
      inline: false
    });
  }

  if (failed.length > 0) {
    const errorLines = failed.map((action) => {
      const message = (
        action.errorMessage ??
        "Error desconocido"
      ).replace(/\s+/g, " ").trim();

      return `❌ <#${action.channelId}> — ${message.slice(0, 180)}`;
    });

    embed.addFields({
      name: "Errores",
      value: cleanupLineList(errorLines, "errores adicionales"),
      inline: false
    });
  }

  embed.addFields({
    name: "Duración total",
    value: cleanupDuration(completedAt - startedAt),
    inline: true
  });

  await channel.send({
    embeds: [embed],
    allowedMentions: { parse: [] }
  });
}

async function getLinkedLogChannelId(
  guildId: string
): Promise<string | null> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const result =
    await database.query<{
      channel_id: string;
    }>(
      `
        SELECT
          channel_id::TEXT
            AS channel_id
        FROM ${schema}.linked_channels
        WHERE guild_id = $1
          AND channel_type = 'logs'
        LIMIT 1
      `,
      [guildId]
    );

  return (
    result.rows[0]
      ?.channel_id ??
    null
  );
}

async function resolveLogChannel(
  client: Client,
  guildId: string,
  channelId: string
): Promise<
  | TextChannel
  | NewsChannel
  | null
> {
  const guild =
    client.guilds.cache.get(
      guildId
    ) ??
    await client.guilds
      .fetch(
        guildId
      )
      .catch(
        () => null
      );

  if (!guild) {
    return null;
  }

  const channel =
    guild.channels.cache.get(
      channelId
    ) ??
    await guild.channels
      .fetch(
        channelId
      )
      .catch(
        () => null
      );

  if (!channel) {
    return null;
  }

  if (
    channel.type !==
      ChannelType.GuildText &&
    channel.type !==
      ChannelType.GuildAnnouncement
  ) {
    return null;
  }

  const botMember =
    guild.members.me;

  if (!botMember) {
    return null;
  }

  const permissions =
    channel.permissionsFor(
      botMember
    );

  if (
    !permissions?.has(
      PermissionFlagsBits.ViewChannel
    ) ||
    !permissions.has(
      PermissionFlagsBits.SendMessages
    ) ||
    !permissions.has(
      PermissionFlagsBits.EmbedLinks
    )
  ) {
    throw new Error(
      "VEXEN no tiene ViewChannel, SendMessages y EmbedLinks en el canal de logs."
    );
  }

  return channel as
    | TextChannel
    | NewsChannel;
}

async function getWatermark(
  guildId: string,
  source: DispatchSource
): Promise<number | null> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const result =
    await database.query<{
      last_record_id:
        string |
        number;
    }>(
      `
        SELECT
          last_record_id
        FROM ${schema}.audit_log_dispatch_state
        WHERE guild_id = $1
          AND source = $2
        LIMIT 1
      `,
      [
        guildId,
        source
      ]
    );

  if (!result.rows[0]) {
    return null;
  }

  return Number(
    result.rows[0]
      .last_record_id
  );
}

async function setWatermark(
  guildId: string,
  source: DispatchSource,
  id: number
): Promise<void> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  await database.query(
    `
      INSERT INTO ${schema}.audit_log_dispatch_state (
        guild_id,
        source,
        last_record_id,
        updated_at
      )
      VALUES (
        $1,
        $2,
        $3,
        NOW()
      )
      ON CONFLICT (
        guild_id,
        source
      )
      DO UPDATE SET
        last_record_id =
          EXCLUDED.last_record_id,
        updated_at = NOW()
    `,
    [
      guildId,
      source,
      id
    ]
  );
}

async function maxEligibleId(
  guildId: string,
  source: DispatchSource
): Promise<number> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  let query = "";

  if (
    source === "audit"
  ) {
    query =
      `
        SELECT
          COALESCE(
            MAX(id),
            0
          ) AS max_id
        FROM ${schema}.audit_logs
        WHERE guild_id = $1
      `;
  } else if (
    source ===
    "member_action"
  ) {
    query =
      `
        SELECT
          COALESCE(
            MAX(id),
            0
          ) AS max_id
        FROM ${schema}.member_actions
        WHERE guild_id = $1
          AND status IN (
            'completed',
            'failed'
          )
      `;
  } else {
    query =
      `
        SELECT
          COALESCE(
            MAX(id),
            0
          ) AS max_id
        FROM ${schema}.embed_actions
        WHERE guild_id = $1
          AND status IN (
            'completed',
            'failed'
          )
      `;
  }

  const result =
    await database.query<{
      max_id:
        string |
        number;
    }>(
      query,
      [guildId]
    );

  return Number(
    result.rows[0]
      ?.max_id ??
    0
  );
}

async function initializeWatermarks(
  guildId: string
): Promise<void> {
  for (
    const source
    of SOURCES
  ) {
    const current =
      await getWatermark(
        guildId,
        source
      );

    if (
      current !== null
    ) {
      continue;
    }

    await setWatermark(
      guildId,
      source,
      await maxEligibleId(
        guildId,
        source
      )
    );
  }
}

async function advanceAllToCurrent(
  guildId: string
): Promise<void> {
  for (
    const source
    of SOURCES
  ) {
    await setWatermark(
      guildId,
      source,
      await maxEligibleId(
        guildId,
        source
      )
    );
  }
}

async function fetchAuditRecords(
  guildId: string,
  afterId: number
): Promise<DispatchRecord[]> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const result =
    await database.query(
      `
        SELECT
          audit.id,
          audit.guild_id,
          audit.actor_id,
          audit.action,
          audit.target_type,
          audit.target_id,
          audit.metadata,
          audit.created_at,
          automatic_cleanup.cleanup_batch_key,
          manual_cleanup.cleanup_manual_action_id
        FROM ${schema}.audit_logs AS audit
        LEFT JOIN LATERAL (
          SELECT
            action.created_at
              AS cleanup_batch_key
          FROM ${schema}.cleanup_actions AS action
          WHERE audit.action IN (
              'cleanup_completed',
              'cleanup_failed'
            )
            AND audit.target_type = 'channel'
            AND audit.metadata->>'source' = 'automatic'
            AND action.guild_id = audit.guild_id
            AND action.channel_id::TEXT = audit.target_id
            AND action.source = 'automatic'
            AND action.operation = 'delete'
            AND action.status IN (
              'completed',
              'failed'
            )
            AND action.completed_at IS NOT NULL
            AND ABS(
              EXTRACT(
                EPOCH FROM (
                  action.completed_at - audit.created_at
                )
              )
            ) <= 300
          ORDER BY
            ABS(
              EXTRACT(
                EPOCH FROM (
                  action.completed_at - audit.created_at
                )
              )
            ) ASC,
            action.id DESC
          LIMIT 1
        ) AS automatic_cleanup ON TRUE
        LEFT JOIN LATERAL (
          SELECT
            action.id::TEXT
              AS cleanup_manual_action_id
          FROM ${schema}.cleanup_actions AS action
          WHERE audit.action IN (
              'cleanup_completed',
              'cleanup_failed'
            )
            AND audit.target_type = 'channel'
            AND audit.metadata->>'source' = 'manual'
            AND action.guild_id = audit.guild_id
            AND action.channel_id::TEXT = audit.target_id
            AND action.actor_id IS NOT DISTINCT FROM audit.actor_id
            AND action.source = 'manual'
            AND action.operation = 'delete'
            AND action.status IN (
              'completed',
              'failed'
            )
            AND action.completed_at IS NOT NULL
            AND ABS(
              EXTRACT(
                EPOCH FROM (
                  action.completed_at - audit.created_at
                )
              )
            ) <= 300
          ORDER BY
            ABS(
              EXTRACT(
                EPOCH FROM (
                  action.completed_at - audit.created_at
                )
              )
            ) ASC,
            action.id DESC
          LIMIT 1
        ) AS manual_cleanup ON TRUE
        WHERE audit.guild_id = $1
          AND audit.id > $2
        ORDER BY audit.id ASC
        LIMIT 100
      `,
      [
        guildId,
        afterId
      ]
    );

  return result.rows.map(
    (row) => ({
      id:
        String(row.id),
      source:
        "audit" as const,
      guildId:
        String(
          row.guild_id
        ),
      actorId:
        row.actor_id
          ? String(
              row.actor_id
            )
          : null,
      action:
        String(
          row.action
        ),
      targetType:
        row.target_type
          ? String(
              row.target_type
            )
          : null,
      targetId:
        row.target_id
          ? String(
              row.target_id
            )
          : null,
      metadata:
        (
          row.metadata ??
          {}
        ) as
          Record<
            string,
            unknown
          >,
      status:
        "completed" as const,
      errorMessage: null,
      createdAt:
        row.created_at,
      cleanupBatchKey:
        row.cleanup_batch_key
          ? new Date(
              row.cleanup_batch_key
            ).toISOString()
          : null,
      cleanupManualActionId:
        row.cleanup_manual_action_id
          ? String(
              row.cleanup_manual_action_id
            )
          : null
    })
  );
}

async function fetchMemberActionRecords(
  guildId: string,
  afterId: number
): Promise<DispatchRecord[]> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const result =
    await database.query(
      `
        SELECT
          action.id,
          action.guild_id,
          action.actor_id,
          action.action_type,
          action.target_user_id,
          action.role_id,
          action.payload,
          action.status,
          action.error_message,
          action.created_at,
          role.name
            AS role_name
        FROM ${schema}.member_actions
          AS action
        LEFT JOIN ${schema}.guild_roles
          AS role
          ON role.guild_id =
            action.guild_id
          AND role.role_id =
            action.role_id
        WHERE action.guild_id = $1
          AND action.id > $2
          AND action.status IN (
            'completed',
            'failed'
          )
        ORDER BY action.id ASC
        LIMIT 25
      `,
      [
        guildId,
        afterId
      ]
    );

  return result.rows.map(
    (row) => {
      const metadata =
        {
          ...(
            row.payload ??
            {}
          )
        } as
          Record<
            string,
            unknown
          >;

      if (row.role_id) {
        metadata.roleId =
          String(
            row.role_id
          );
      }

      if (row.role_name) {
        metadata.roleName =
          String(
            row.role_name
          );
      }

      return {
        id:
          String(row.id),
        source:
          "member_action" as const,
        guildId:
          String(
            row.guild_id
          ),
        actorId:
          row.actor_id
            ? String(
                row.actor_id
              )
            : null,
        action:
          String(
            row.action_type
          ),
        targetType:
          "member",
        targetId:
          String(
            row.target_user_id
          ),
        metadata,
        status:
          row.status ===
            "failed"
            ? "failed"
            : "completed",
        errorMessage:
          row.error_message
            ? String(
                row.error_message
              )
            : null,
        createdAt:
          row.created_at
      } satisfies
        DispatchRecord;
    }
  );
}

async function fetchEmbedActionRecords(
  guildId: string,
  afterId: number
): Promise<DispatchRecord[]> {
  const database =
    getDatabasePool();

  const schema =
    schemaIdentifier();

  const result =
    await database.query(
      `
        SELECT
          id,
          guild_id,
          actor_id,
          channel_id,
          message_id,
          status,
          error_message,
          created_at
        FROM ${schema}.embed_actions
        WHERE guild_id = $1
          AND id > $2
          AND status IN (
            'completed',
            'failed'
          )
        ORDER BY id ASC
        LIMIT 25
      `,
      [
        guildId,
        afterId
      ]
    );

  return result.rows.map(
    (row) => ({
      id:
        String(row.id),
      source:
        "embed_action" as const,
      guildId:
        String(
          row.guild_id
        ),
      actorId:
        row.actor_id
          ? String(
              row.actor_id
            )
          : null,
      action:
        "embed_publish",
      targetType:
        "channel",
      targetId:
        String(
          row.channel_id
        ),
      metadata:
        row.message_id
          ? {
              messageId:
                String(
                  row.message_id
                )
            }
          : {},
      status:
        row.status ===
          "failed"
          ? "failed"
          : "completed",
      errorMessage:
        row.error_message
          ? String(
              row.error_message
            )
          : null,
      createdAt:
        row.created_at
    })
  );
}

async function fetchPendingRecords(
  guildId: string
): Promise<DispatchRecord[]> {
  const watermarks =
    new Map<
      DispatchSource,
      number
    >();

  for (
    const source
    of SOURCES
  ) {
    watermarks.set(
      source,
      (
        await getWatermark(
          guildId,
          source
        )
      ) ?? 0
    );
  }

  const [
    audit,
    member,
    embed
  ] =
    await Promise.all([
      fetchAuditRecords(
        guildId,
        watermarks.get(
          "audit"
        ) ?? 0
      ),

      fetchMemberActionRecords(
        guildId,
        watermarks.get(
          "member_action"
        ) ?? 0
      ),

      fetchEmbedActionRecords(
        guildId,
        watermarks.get(
          "embed_action"
        ) ?? 0
      )
    ]);

  return [
    ...audit,
    ...member,
    ...embed
  ].sort(
    (a, b) =>
      new Date(
        a.createdAt
      ).getTime() -
      new Date(
        b.createdAt
      ).getTime()
  );
}

async function sendRecord(
  channel:
    | TextChannel
    | NewsChannel,
  record:
    DispatchRecord
): Promise<void> {
  const embed =
    new EmbedBuilder()
      .setColor(
        0xffffff
      )
      .setTitle(
        humanAction(
          record.action
        ).slice(
          0,
          256
        )
      )
      .setFooter({
        text:
          `VEXEN Control · ${sourceLabel(
            record.source
          )} #${record.id}`
      })
      .setTimestamp(
        new Date(
          record.createdAt
        )
      );

  const actor =
    record.actorId
      ? `<@${record.actorId}>`
      : "Sistema";

  embed.addFields({
    name:
      "Realizado por",
    value:
      actor,
    inline: true
  });

  const target =
    targetLabel(
      record
    );

  if (target) {
    embed.addFields({
      name: "Objetivo",
      value:
        target.slice(
          0,
          1024
        ),
      inline: true
    });
  }

  embed.addFields({
    name: "Resultado",
    value:
      record.status ===
        "failed"
        ? "Fallido"
        : "Completado",
    inline: true
  });

  const details =
    formatMetadata(
      record.metadata
    );

  if (details) {
    embed.addFields({
      name: "Detalles",
      value: details,
      inline: false
    });
  }

  if (
    record.errorMessage
  ) {
    embed.addFields({
      name: "Error",
      value:
        record.errorMessage
          .slice(
            0,
            1000
          ),
      inline: false
    });
  }

  await channel.send({
    embeds: [embed],
    allowedMentions: {
      parse: []
    }
  });
}

async function processLogs(
  client: Client,
  options: WorkerOptions
): Promise<void> {
  if (
    !client.isReady() ||
    !options.mainGuildId
  ) {
    return;
  }

  const guildId =
    options.mainGuildId;

  await initializeWatermarks(
    guildId
  );

  const channelId =
    await getLinkedLogChannelId(
      guildId
    );

  if (!channelId) {
    await advanceAllToCurrent(
      guildId
    );

    return;
  }

  let channel:
    | TextChannel
    | NewsChannel
    | null = null;

  try {
    channel =
      await resolveLogChannel(
        client,
        guildId,
        channelId
      );
  } catch (error) {
    warnOnce(
      `permissions:${channelId}`,
      `[VEXEN LOGS] ${
        error instanceof Error
          ? error.message
          : String(error)
      }`
    );

    return;
  }

  if (!channel) {
    warnOnce(
      `missing:${channelId}`,
      `[VEXEN LOGS] El canal vinculado ${channelId} ya no existe o no es un canal de texto.`
    );

    await advanceAllToCurrent(
      guildId
    );

    return;
  }

  const records =
    await fetchPendingRecords(
      guildId
    );
  const summarizedCleanupBatches =
    new Set<string>();

  for (
    const record
    of records
  ) {
    try {
      if (
        isAutomaticCleanupRecord(
          record
        ) &&
        record.cleanupBatchKey
      ) {
        const batchKey =
          record.cleanupBatchKey;

        if (
          !summarizedCleanupBatches.has(
            batchKey
          )
        ) {
          const batch =
            await fetchCleanupBatchState(
              guildId,
              batchKey
            );
          // La API marca la acción como final antes de escribir su audit log.
          // Esperamos a que toda la tanda y todos sus registros estén persistidos
          // para publicar exactamente un resumen y no uno por canal.
          if (
            !batch.complete ||
            !batch.auditComplete
          ) {
            break;
          }

          await sendCleanupBatchSummary(
            channel,
            batch
          );
          summarizedCleanupBatches.add(
            batchKey
          );
        }

        await setWatermark(
          guildId,
          record.source,
          Number(record.id)
        );
        continue;
      }

      if (
        isManualCleanupRecord(
          record
        ) &&
        record.cleanupManualActionId
      ) {
        const batch =
          await fetchManualCleanupBatchState(
            guildId,
            record.cleanupManualActionId
          );

        // "Limpiar ahora" puede crear varias acciones seguidas. Esperamos
        // un pequeño periodo sin nuevas acciones del mismo actor y a que
        // todas terminen/auditen antes de publicar un único resumen.
        if (
          !batch.quiet ||
          !batch.complete ||
          !batch.auditComplete
        ) {
          break;
        }

        if (
          batch.actions.length > 1
        ) {
          if (
            !summarizedCleanupBatches.has(
              batch.key
            )
          ) {
            await sendCleanupBatchSummary(
              channel,
              batch
            );
            summarizedCleanupBatches.add(
              batch.key
            );
          }
        } else {
          // Una limpieza manual aislada conserva el log individual existente.
          await sendRecord(
            channel,
            record
          );
        }

        await setWatermark(
          guildId,
          record.source,
          Number(record.id)
        );
        continue;
      }

      await sendRecord(
        channel,
        record
      );

      await setWatermark(
        guildId,
        record.source,
        Number(
          record.id
        )
      );
    } catch (error) {
      warnOnce(
        `send:${channelId}`,
        `[VEXEN LOGS] No se pudo enviar el registro ${record.source}:${record.id}: ${
          error instanceof Error
            ? error.message
            : String(error)
        }`
      );

      break;
    }
  }
}

export function startAuditLogDiscordWorker(
  client: Client,
  options: WorkerOptions
): () => void {
  const intervalMs =
    Math.max(
      3_000,
      options.intervalMs ??
        4_000
    );

  let running = false;
  let stopped = false;

  const tick =
    async (): Promise<void> => {
      if (
        stopped ||
        running
      ) {
        return;
      }

      running = true;

      try {
        await processLogs(
          client,
          options
        );
      } catch (error) {
        warnOnce(
          "worker",
          `[VEXEN LOGS] Error en el worker: ${
            error instanceof Error
              ? error.message
              : String(error)
          }`
        );
      } finally {
        running = false;
      }
    };

  void tick();

  const timer =
    setInterval(
      () => {
        void tick();
      },
      intervalMs
    );

  console.log(
    `[VEXEN LOGS] Worker iniciado cada ${intervalMs} ms.`
  );

  return () => {
    stopped = true;
    clearInterval(
      timer
    );

    console.log(
      "[VEXEN LOGS] Worker detenido."
    );
  };
}
