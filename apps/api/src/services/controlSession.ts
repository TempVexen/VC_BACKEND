import {
  getDatabasePool,
  getDatabaseSchema
} from "@vexmod/database";

import { environment } from "../config/environment.js";
import {
  bearerSessionToken,
  findStaffSession
} from "../routes/auth.js";
import { authorizeStaffUser } from "./staffAuthorization.js";

export type ControlSessionContext = {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  roleIds: string[];
  isGuildOwner: boolean;
  hasOwnerRole: boolean;
};

function schemaIdentifier(): string {
  const schema = getDatabaseSchema();
  return `"${schema.replaceAll('"', '""')}"`;
}

export async function authenticateControlSession(
  authorization: string | undefined
): Promise<ControlSessionContext | null> {
  const token = bearerSessionToken(authorization);
  if (!token) return null;

  const session = await findStaffSession(token);
  if (!session) return null;

  const authorizationResult = await authorizeStaffUser(
    environment.mainGuildId,
    session.user_id
  );
  if (!authorizationResult.authorized) return null;

  const database = getDatabasePool();
  const schema = schemaIdentifier();
  const ownerResult = await database.query<{
    owner_id: string | null;
    has_owner_role: boolean;
  }>(
    `
      SELECT
        gp.owner_id::TEXT AS owner_id,
        EXISTS (
          SELECT 1
          FROM ${schema}.guild_members gm
          JOIN ${schema}.guild_roles gr
            ON gr.guild_id = gm.guild_id
           AND gr.role_id = ANY(gm.role_ids)
          WHERE gm.guild_id = $1
            AND gm.user_id = $2
            AND UPPER(TRIM(gr.name)) = 'OWNER'
        ) AS has_owner_role
      FROM ${schema}.guild_profiles gp
      WHERE gp.guild_id = $1
      LIMIT 1
    `,
    [environment.mainGuildId, session.user_id]
  );

  const row = ownerResult.rows[0];
  return {
    userId: session.user_id,
    username: session.username,
    displayName: session.display_name,
    avatarUrl: session.avatar_url,
    roleIds: authorizationResult.roleIds,
    isGuildOwner: row?.owner_id === session.user_id,
    hasOwnerRole: Boolean(row?.has_owner_role)
  };
}

export function hasOwnerControlAccess(context: ControlSessionContext): boolean {
  return context.isGuildOwner || context.hasOwnerRole;
}
