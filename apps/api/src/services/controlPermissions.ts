import {
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

import { environment } from "../config/environment.js";
import type { ControlSessionContext } from "./controlSession.js";

export const CONTROL_PERMISSION_CATALOG = [
  ["home.view", "Inicio", "Ver el panel principal"],
  ["statistics.view", "Estadísticas", "Ver estadísticas del servidor"],
  ["server.view", "Servidor", "Ver información del servidor"],
  ["members.view", "Miembros", "Ver miembros y perfiles"],
  ["members.roles", "Miembros", "Agregar o retirar roles"],
  ["members.timeout", "Miembros", "Aplicar o retirar timeout"],
  ["members.kick", "Miembros", "Expulsar miembros"],
  ["members.ban", "Miembros", "Banear o desbanear miembros"],
  ["verification.view", "Verificación", "Ver actividad y configuración visible"],
  ["verification.verify", "Verificación", "Ejecutar verificación normal"],
  ["verification.force", "Verificación", "Forzar una transferencia"],
  ["verification.configure", "Verificación", "Editar transferencias y roles"],
  ["verification.direct_access", "Verificación", "Gestionar acceso directo"],
  ["verification.panel", "Verificación", "Editar o publicar el panel"],
  ["welcome.view", "Bienvenida", "Ver la configuración y actividad de bienvenida"],
  ["welcome.configure", "Bienvenida", "Configurar bienvenida pública e Inbox automático"],
  ["welcome.test", "Bienvenida", "Enviar pruebas de bienvenida"],
  ["inbox.view", "Inbox", "Ver el módulo e historial de Inbox"],
  ["inbox.send", "Inbox", "Enviar mensajes privados desde VEXEN"],
  ["inbox.history", "Inbox", "Consultar historial de envíos"],
  ["voice.view", "Voz temporal", "Ver configuración y canales temporales"],
  ["voice.configure", "Voz temporal", "Configurar reglas, canales y panel VC"],
  ["voice.manage", "Voz temporal", "Administrar cualquier canal temporal activo"],
  ["moderation.view", "Moderación", "Ver herramientas de moderación"],
  ["moderation.warn", "Moderación", "Advertir miembros"],
  ["moderation.timeout", "Moderación", "Gestionar timeout"],
  ["moderation.ban", "Moderación", "Banear o desbanear"],
  ["tickets.view", "Tickets", "Ver tickets autorizados"],
  ["tickets.reply", "Tickets", "Responder tickets"],
  ["tickets.close", "Tickets", "Cerrar tickets"],
  ["tickets.configure", "Tickets", "Editar configuración y categorías"],
  ["tickets.panel", "Tickets", "Editar o publicar el panel"],
  ["tickets.history", "Tickets", "Gestionar historial y contador"],
  ["embeds.view", "Embeds", "Ver el editor de embeds"],
  ["embeds.publish", "Embeds", "Publicar embeds"],
  ["role_panels.view", "Paneles de roles", "Ver paneles de roles"],
  ["role_panels.manage", "Paneles de roles", "Gestionar paneles de roles"],
  ["autoroles.view", "Autoroles", "Ver autoroles"],
  ["autoroles.manage", "Autoroles", "Gestionar autoroles"],
  ["cleanup.view", "Limpieza", "Ver el módulo de limpieza"],
  ["cleanup.run", "Limpieza", "Ejecutar limpieza manual"],
  ["cleanup.configure", "Limpieza", "Modificar configuración de limpieza"],
  ["administration.view", "Administración", "Ver administración estructural"],
  ["administration.modify", "Administración", "Crear o editar estructura"],
  ["administration.destructive", "Administración", "Ejecutar acciones destructivas"],
  ["logs.view", "Registros", "Ver registros"],
  ["settings.view", "Configuración", "Ver Configuración"],
  ["settings.channels", "Configuración", "Configurar canales globales"],
  ["settings.notifications", "Configuración", "Configurar notificaciones propias"],
  ["settings.updates", "Configuración", "Ver actualizaciones"],
  ["settings.advanced", "Configuración", "Ver diagnóstico avanzado"],
  ["settings.access.manage", "Configuración", "Gestionar accesos y permisos"],
  ["settings.sessions.manage", "Configuración", "Revocar sesiones"],
] as const;

export type ControlPermission = typeof CONTROL_PERMISSION_CATALOG[number][0];

const ALL_PERMISSIONS = CONTROL_PERMISSION_CATALOG.map(([key]) => key) as ControlPermission[];

const VIEW_PERMISSIONS = ALL_PERMISSIONS.filter((permission) =>
  permission.endsWith(".view") ||
  permission === "settings.notifications" ||
  permission === "settings.updates"
);

const MODERATOR_PERMISSIONS: ControlPermission[] = [
  ...VIEW_PERMISSIONS,
  "members.roles",
  "members.timeout",
  "moderation.warn",
  "moderation.timeout",
  "moderation.ban",
  "tickets.reply",
  "tickets.close",
  "verification.verify"
];

const STAFF_PERMISSIONS: ControlPermission[] = [
  ...MODERATOR_PERMISSIONS,
  "members.kick",
  "embeds.publish",
  "role_panels.manage",
  "autoroles.manage",
  "cleanup.run",
  "verification.force",
  "welcome.view",
  "welcome.test",
  "inbox.view",
  "inbox.send",
  "inbox.history",
  "voice.view"
];

const ADMIN_PERMISSIONS: ControlPermission[] = ALL_PERMISSIONS.filter((permission) =>
  permission !== "settings.access.manage" &&
  permission !== "settings.sessions.manage"
);

export const CONTROL_PROFILES: Record<string, {
  key: string;
  label: string;
  description: string;
  permissions: ControlPermission[];
}> = {
  readonly: {
    key: "readonly",
    label: "Solo lectura",
    description: "Consulta información sin ejecutar cambios administrativos.",
    permissions: [...new Set(VIEW_PERMISSIONS)]
  },
  moderator: {
    key: "moderator",
    label: "Moderador",
    description: "Miembros, moderación y soporte operativo.",
    permissions: [...new Set(MODERATOR_PERMISSIONS)]
  },
  staff: {
    key: "staff",
    label: "Staff",
    description: "Operación diaria con tickets, verificación y herramientas de comunidad.",
    permissions: [...new Set(STAFF_PERMISSIONS)]
  },
  administrator: {
    key: "administrator",
    label: "Administrador",
    description: "Administración amplia sin poder delegar el control de acceso.",
    permissions: [...new Set(ADMIN_PERMISSIONS)]
  },
  full: {
    key: "full",
    label: "Acceso completo",
    description: "Todos los permisos delegables de CONTROL.",
    permissions: [...ALL_PERMISSIONS]
  }
};

function schemaIdentifier(): string {
  return `"${getDatabaseSchema().replaceAll('"', '""')}"`;
}

function validPermissions(values: readonly string[]): ControlPermission[] {
  const allowed = new Set<string>(ALL_PERMISSIONS);
  return [...new Set(values.filter((value): value is ControlPermission => allowed.has(value)))];
}

export function profilePermissions(profileKey: string): ControlPermission[] {
  const profile = CONTROL_PROFILES[profileKey] ?? CONTROL_PROFILES["staff"];
  return profile ? [...profile.permissions] : [];
}

export function normalizePermissionSelection(
  profileKey: string,
  permissions: readonly string[] | undefined
): ControlPermission[] {
  const selected = validPermissions(permissions ?? []);
  if (profileKey === "custom") return selected;
  if (selected.length > 0) return selected;
  return profilePermissions(profileKey);
}

export async function resolveControlPermissions(
  context: ControlSessionContext
): Promise<{
  profileKey: string;
  permissions: ControlPermission[];
  source: "guild_owner" | "owner_role" | "user" | "roles" | "default";
}> {
  if (context.isGuildOwner) {
    return {
      profileKey: "owner",
      permissions: [...ALL_PERMISSIONS],
      source: "guild_owner"
    };
  }

  if (context.hasOwnerRole) {
    return {
      profileKey: "full",
      permissions: ALL_PERMISSIONS.filter((permission) =>
        permission !== "settings.access.manage" && permission !== "settings.sessions.manage"
      ),
      source: "owner_role"
    };
  }

  const database = getDatabasePool();
  const schema = schemaIdentifier();

  const direct = await database.query<{
    profile_key: string;
    permissions: string[];
    explicitly_allowed: boolean;
  }>(
    `
      SELECT
        COALESCE(cua.profile_key, 'staff') AS profile_key,
        COALESCE(cua.permissions, ARRAY[]::TEXT[]) AS permissions,
        EXISTS (
          SELECT 1 FROM ${schema}.allowed_users au
          WHERE au.guild_id = $1 AND au.user_id = $2
        ) AS explicitly_allowed
      FROM (SELECT 1) seed
      LEFT JOIN ${schema}.control_user_access cua
        ON cua.guild_id = $1 AND cua.user_id = $2
      LIMIT 1
    `,
    [environment.mainGuildId, context.userId]
  );

  const directRow = direct.rows[0];
  if (directRow && (directRow.explicitly_allowed || directRow.permissions.length > 0)) {
    const permissions = directRow.permissions.length > 0
      ? validPermissions(directRow.permissions)
      : profilePermissions(directRow.profile_key);
    return {
      profileKey: directRow.profile_key || "staff",
      permissions,
      source: "user"
    };
  }

  if (context.roleIds.length > 0) {
    const roleRows = await database.query<{
      role_id: string;
      profile_key: string | null;
      permissions: string[] | null;
    }>(
      `
        SELECT
          ar.role_id::TEXT AS role_id,
          cra.profile_key,
          cra.permissions
        FROM ${schema}.allowed_roles ar
        LEFT JOIN ${schema}.control_role_access cra
          ON cra.guild_id = ar.guild_id AND cra.role_id = ar.role_id
        WHERE ar.guild_id = $1
          AND ar.role_id = ANY($2::BIGINT[])
      `,
      [environment.mainGuildId, context.roleIds]
    );

    if (roleRows.rows.length > 0) {
      const permissions = new Set<ControlPermission>();
      let profileKey = roleRows.rows.length === 1
        ? (roleRows.rows[0]?.profile_key || "staff")
        : "combined";

      for (const row of roleRows.rows) {
        const rowPermissions = row.permissions && row.permissions.length > 0
          ? validPermissions(row.permissions)
          : profilePermissions(row.profile_key || "staff");
        rowPermissions.forEach((permission) => permissions.add(permission));
      }

      return {
        profileKey,
        permissions: [...permissions],
        source: "roles"
      };
    }
  }

  return {
    profileKey: "staff",
    permissions: profilePermissions("staff"),
    source: "default"
  };
}

export async function hasControlPermission(
  context: ControlSessionContext,
  permission: ControlPermission
): Promise<boolean> {
  if (context.isGuildOwner) return true;

  if (
    permission === "settings.access.manage" ||
    permission === "settings.sessions.manage"
  ) {
    return false;
  }

  const state = await resolveControlPermissions(context);
  return state.permissions.includes(permission);
}

export function allControlPermissions(): ControlPermission[] {
  return [...ALL_PERMISSIONS];
}
