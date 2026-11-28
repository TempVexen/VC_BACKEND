import type { FastifyReply } from "fastify";

import { authenticateControlSession, type ControlSessionContext } from "./controlSession.js";
import { hasControlPermission, type ControlPermission } from "./controlPermissions.js";

export async function requireControlPermission(
  authorization: string | undefined,
  permission: ControlPermission,
  reply: FastifyReply
): Promise<ControlSessionContext | null> {
  const context = await authenticateControlSession(authorization);
  if (!context) {
    reply.code(401).send({
      success: false,
      error: "UNAUTHORIZED",
      message: "Necesitas una sesión válida de VEXEN CONTROL."
    });
    return null;
  }

  if (!(await hasControlPermission(context, permission))) {
    reply.code(403).send({
      success: false,
      error: "CONTROL_PERMISSION_REQUIRED",
      permission,
      message: "Tu perfil no tiene permiso para realizar esta acción."
    });
    return null;
  }

  return context;
}


export async function requireAnyControlPermission(
  authorization: string | undefined,
  permissions: readonly ControlPermission[],
  reply: FastifyReply
): Promise<ControlSessionContext | null> {
  const context = await authenticateControlSession(authorization);
  if (!context) {
    reply.code(401).send({
      success: false,
      error: "UNAUTHORIZED",
      message: "Necesitas una sesión válida de VEXEN CONTROL."
    });
    return null;
  }

  for (const permission of permissions) {
    if (await hasControlPermission(context, permission)) {
      return context;
    }
  }

  reply.code(403).send({
    success: false,
    error: "CONTROL_PERMISSION_REQUIRED",
    permissions,
    message: "Tu perfil no tiene permiso para consultar este recurso."
  });
  return null;
}
