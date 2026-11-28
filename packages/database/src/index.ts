import {
  Client,
  Pool,
  type PoolClient
} from "pg";

let pool: Pool | null = null;
let activeSchema = "vexen";
let ticketsSchema = "vexen_tickets";
let verificationSchema = "vexen_verification";

function requireEnvironmentVariable(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`${name} no está configurado.`);
  }

  return value;
}

function validateSchemaName(schema: string): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(schema)) {
    throw new Error(
      "DATABASE_SCHEMA contiene caracteres no permitidos."
    );
  }

  return schema.toLowerCase();
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function getSchemaIdentifier(): string {
  return quoteIdentifier(activeSchema);
}

export function getDatabasePool(): Pool {
  if (!pool) {
    throw new Error(
      "La conexión PostgreSQL todavía no ha sido inicializada."
    );
  }

  return pool;
}

export function getDatabaseSchema(): string {
  return activeSchema;
}

export function getTicketsDatabaseSchema(): string {
  return ticketsSchema;
}

export function getVerificationDatabaseSchema(): string {
  return verificationSchema;
}

export function getDatabasePoolStats(): {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
} {
  const database = getDatabasePool();

  return {
    totalCount: database.totalCount,
    idleCount: database.idleCount,
    waitingCount: database.waitingCount
  };
}

export async function createDatabaseListenerClient(): Promise<Client> {
  const databaseUrl = requireEnvironmentVariable("DATABASE_URL");
  const sslEnabled =
    process.env.DATABASE_SSL?.trim().toLowerCase() !== "false";

  const client = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5_000,
    ssl: sslEnabled
      ? {
          rejectUnauthorized: false
        }
      : undefined
  });

  await client.connect();
  return client;
}

async function runSchemaMigration(
  client: PoolClient
): Promise<void> {
  const schema = getSchemaIdentifier();

  await client.query(`
    CREATE SCHEMA IF NOT EXISTS ${schema};
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.whitelist (
      guild_id BIGINT PRIMARY KEY,
      guild_name TEXT,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      licensed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      licensed_by BIGINT,
      expires_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.staff_sessions (
      session_token_hash TEXT PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      username TEXT NOT NULL,
      display_name TEXT NOT NULL,
      avatar_url TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS staff_sessions_active_idx
    ON ${schema}.staff_sessions (
      guild_id,
      expires_at,
      revoked_at
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.allowed_roles (
      guild_id BIGINT NOT NULL,
      role_id BIGINT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, role_id)
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.allowed_users (
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id)
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.control_role_access (
      guild_id BIGINT NOT NULL,
      role_id BIGINT NOT NULL,
      profile_key TEXT NOT NULL DEFAULT 'staff',
      permissions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
      updated_by BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, role_id)
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.control_user_access (
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      profile_key TEXT NOT NULL DEFAULT 'staff',
      permissions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
      updated_by BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id)
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.control_preferences (
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      theme_id TEXT NOT NULL DEFAULT 'nebula',
      restore_last_section BOOLEAN NOT NULL DEFAULT TRUE,
      last_section TEXT NOT NULL DEFAULT 'home',
      timezone TEXT NOT NULL DEFAULT 'America/Bogota',
      date_format TEXT NOT NULL DEFAULT 'dd/MM/yyyy',
      notification_preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id)
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.control_notifications (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      topic TEXT NOT NULL,
      entity_id TEXT,
      event_type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      target_permission TEXT,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS control_notifications_guild_idx
    ON ${schema}.control_notifications (guild_id, id DESC);
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.control_notification_reads (
      notification_id BIGINT NOT NULL
        REFERENCES ${schema}.control_notifications(id)
        ON DELETE CASCADE,
      user_id BIGINT NOT NULL,
      read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (notification_id, user_id)
    );
  `);

  await client.query(`
    ALTER TABLE ${schema}.staff_sessions
      ADD COLUMN IF NOT EXISTS device_label TEXT,
      ADD COLUMN IF NOT EXISTS client_platform TEXT;
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.linked_channels (
      guild_id BIGINT NOT NULL,
      channel_type TEXT NOT NULL,
      channel_id BIGINT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, channel_type)
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.guild_settings (
      guild_id BIGINT PRIMARY KEY,
      settings JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.autoroles (
      guild_id BIGINT NOT NULL,
      role_id BIGINT NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, role_id)
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.reaction_roles (
      guild_id BIGINT NOT NULL,
      channel_id BIGINT NOT NULL,
      message_id BIGINT NOT NULL,
      emoji_key TEXT NOT NULL,
      role_id BIGINT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (message_id, emoji_key)
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.role_panels (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      channel_id BIGINT NOT NULL,
      message_id BIGINT UNIQUE,
      title TEXT NOT NULL,
      description TEXT,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_by BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.role_panel_options (
      panel_id BIGINT NOT NULL
        REFERENCES ${schema}.role_panels(id)
        ON DELETE CASCADE,
      custom_id TEXT NOT NULL UNIQUE,
      role_id BIGINT NOT NULL,
      label TEXT NOT NULL,
      emoji TEXT,
      button_style SMALLINT NOT NULL DEFAULT 2,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (panel_id, role_id)
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS role_panels_guild_idx
    ON ${schema}.role_panels (guild_id, enabled);
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS role_panel_options_panel_idx
    ON ${schema}.role_panel_options (panel_id, position);
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.guild_channels (
      guild_id BIGINT NOT NULL,
      channel_id BIGINT NOT NULL,
      name TEXT NOT NULL,
      channel_type INTEGER NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      parent_id BIGINT,
      nsfw BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      PRIMARY KEY (
        guild_id,
        channel_id
      )
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS guild_channels_position_idx
    ON ${schema}.guild_channels (
      guild_id,
      channel_type,
      position ASC
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.guild_roles (
      guild_id BIGINT NOT NULL,
      role_id BIGINT NOT NULL,
      name TEXT NOT NULL,
      color INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL DEFAULT 0,
      managed BOOLEAN NOT NULL DEFAULT FALSE,
      mentionable BOOLEAN NOT NULL DEFAULT FALSE,
      hoist BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      PRIMARY KEY (
        guild_id,
        role_id
      )
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS guild_roles_position_idx
    ON ${schema}.guild_roles (
      guild_id,
      position DESC
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.guild_profiles (
      guild_id BIGINT PRIMARY KEY,
      name TEXT NOT NULL,
      icon_url TEXT,
      owner_id BIGINT,
      member_count INTEGER NOT NULL DEFAULT 0,
      human_count INTEGER NOT NULL DEFAULT 0,
      bot_count INTEGER NOT NULL DEFAULT 0,
      role_count INTEGER NOT NULL DEFAULT 0,
      channel_count INTEGER NOT NULL DEFAULT 0,
      text_channel_count INTEGER NOT NULL DEFAULT 0,
      voice_channel_count INTEGER NOT NULL DEFAULT 0,
      category_count INTEGER NOT NULL DEFAULT 0,
      boost_count INTEGER NOT NULL DEFAULT 0,
      boost_tier INTEGER NOT NULL DEFAULT 0,
      discord_created_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.guild_statistics (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      member_count INTEGER NOT NULL DEFAULT 0,
      bot_count INTEGER NOT NULL DEFAULT 0,
      human_count INTEGER NOT NULL DEFAULT 0,
      recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS guild_statistics_lookup_idx
    ON ${schema}.guild_statistics (
      guild_id,
      recorded_at DESC
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.member_events (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      event_type TEXT NOT NULL
        CHECK (event_type IN ('join', 'leave')),
      is_bot BOOLEAN NOT NULL DEFAULT FALSE,
      username TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS member_events_lookup_idx
    ON ${schema}.member_events (
      guild_id,
      event_type,
      created_at DESC
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.guild_members (
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      username TEXT NOT NULL,
      display_name TEXT NOT NULL,
      avatar_url TEXT,
      bot BOOLEAN NOT NULL DEFAULT FALSE,
      joined_at TIMESTAMPTZ,
      discord_created_at TIMESTAMPTZ NOT NULL,
      role_ids BIGINT[] NOT NULL DEFAULT ARRAY[]::BIGINT[],
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id)
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS guild_members_lookup_idx
    ON ${schema}.guild_members (
      guild_id,
      bot,
      username
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.member_actions (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      actor_id BIGINT,
      action_type TEXT NOT NULL
        CHECK (
          action_type IN (
            'member_role_add',
            'member_role_remove',
            'member_timeout',
            'member_timeout_remove',
            'member_kick',
            'member_ban',
            'member_unban',
            'member_warn'
          )
        ),
      target_user_id BIGINT NOT NULL,
      role_id BIGINT,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
          status IN (
            'pending',
            'processing',
            'completed',
            'failed'
          )
        ),
      error_message TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    SELECT pg_advisory_xact_lock(
      hashtext('${schema}.member_actions_action_type_check')
    );
  `);

  await client.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE
          conname = 'member_actions_action_type_check'
          AND conrelid =
            '${schema}.member_actions'::regclass
          AND pg_get_constraintdef(oid)
            LIKE '%member_warn%'
      ) THEN
        ALTER TABLE ${schema}.member_actions
          DROP CONSTRAINT IF EXISTS
            member_actions_action_type_check;

        ALTER TABLE ${schema}.member_actions
          ADD CONSTRAINT
            member_actions_action_type_check
          CHECK (
            action_type IN (
              'member_role_add',
              'member_role_remove',
              'member_timeout',
              'member_timeout_remove',
              'member_kick',
              'member_ban',
              'member_unban',
              'member_warn'
            )
          );
      END IF;
    END
    $$;
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS member_actions_pending_idx
    ON ${schema}.member_actions (
      status,
      created_at ASC
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS member_actions_guild_idx
    ON ${schema}.member_actions (
      guild_id,
      created_at DESC
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.guild_bans (
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      username TEXT NOT NULL,
      display_name TEXT NOT NULL,
      avatar_url TEXT,
      reason TEXT,
      banned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id)
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS guild_bans_guild_idx
    ON ${schema}.guild_bans (
      guild_id,
      banned_at DESC
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.embed_actions (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      actor_id BIGINT,
      channel_id BIGINT NOT NULL,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,

      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
          status IN (
            'pending',
            'processing',
            'completed',
            'failed'
          )
        ),

      message_id BIGINT,
      error_message TEXT,

      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS embed_actions_pending_idx
      ON ${schema}.embed_actions (
        status,
        created_at ASC
      );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS embed_actions_guild_idx
      ON ${schema}.embed_actions (
        guild_id,
        created_at DESC
      );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS
${schema}.role_panel_actions (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      actor_id BIGINT,
      panel_id BIGINT NOT NULL
        REFERENCES ${schema}.role_panels(id)
        ON DELETE CASCADE,

      operation TEXT NOT NULL
        CHECK (
          operation IN (
            'publish',
            'sync',
            'delete'
          )
        ),

      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
          status IN (
            'pending',
            'processing',
            'completed',
            'failed'
          )
        ),

      message_id BIGINT,
      error_message TEXT,

      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS
role_panel_actions_pending_idx
    ON ${schema}.role_panel_actions (
      status,
      created_at ASC
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS
role_panel_actions_panel_idx
    ON ${schema}.role_panel_actions (
      panel_id,
      created_at DESC
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.cleanup_channels (
      guild_id BIGINT NOT NULL,
      channel_id BIGINT NOT NULL,
      interval_hours INTEGER NOT NULL DEFAULT 24
        CHECK (interval_hours BETWEEN 1 AND 8760),
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      next_run_at TIMESTAMPTZ NOT NULL,
      last_clean_at TIMESTAMPTZ,
      last_deleted_count INTEGER NOT NULL DEFAULT 0,
      created_by BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, channel_id)
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS cleanup_channels_due_idx
    ON ${schema}.cleanup_channels (
      enabled,
      next_run_at ASC
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.cleanup_actions (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      actor_id BIGINT,
      channel_id BIGINT NOT NULL,
      source TEXT NOT NULL DEFAULT 'manual'
        CHECK (source IN ('manual', 'automatic')),
      operation TEXT NOT NULL DEFAULT 'delete'
        CHECK (operation IN ('delete', 'preview')),
      mode TEXT NOT NULL DEFAULT 'all'
        CHECK (mode IN ('all', 'hours', 'days', 'range', 'before')),
      start_at TIMESTAMPTZ,
      end_at TIMESTAMPTZ,
      preserve_pinned BOOLEAN NOT NULL DEFAULT TRUE,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
      scanned_count INTEGER NOT NULL DEFAULT 0,
      deleted_count INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS cleanup_actions_pending_idx
    ON ${schema}.cleanup_actions (
      status,
      created_at ASC
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS cleanup_actions_guild_idx
    ON ${schema}.cleanup_actions (
      guild_id,
      created_at DESC
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.guild_admin_state (
      guild_id BIGINT PRIMARY KEY,
      state JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.server_admin_security (
      guild_id BIGINT PRIMARY KEY,
      password_hash TEXT,
      password_salt TEXT,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TIMESTAMPTZ,
      updated_by BIGINT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.server_templates (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      snapshot JSONB NOT NULL,
      created_by BIGINT,
      automatic BOOLEAN NOT NULL DEFAULT FALSE,
      reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS server_templates_guild_idx
    ON ${schema}.server_templates (guild_id, created_at DESC);
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.server_admin_actions (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      actor_id BIGINT NOT NULL,
      action_type TEXT NOT NULL,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
      result JSONB NOT NULL DEFAULT '{}'::jsonb,
      error_message TEXT,
      snapshot_id BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS server_admin_actions_pending_idx
    ON ${schema}.server_admin_actions (status, created_at ASC);
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS server_admin_actions_guild_idx
    ON ${schema}.server_admin_actions (guild_id, created_at DESC);
  `);


  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.control_events (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      topic TEXT NOT NULL
        CHECK (topic IN ('tickets', 'verification', 'administration', 'welcome', 'inbox', 'voice', 'discord')),
      entity_id TEXT,
      event_type TEXT NOT NULL,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS control_events_stream_idx
    ON ${schema}.control_events (guild_id, id ASC);
  `);

  /* VEXEN CONTROL realtime + Bienvenida + Inbox + Voz temporal. */
  await client.query(`
    ALTER TABLE ${schema}.control_events
      DROP CONSTRAINT IF EXISTS control_events_topic_check;
  `);
  await client.query(`
    ALTER TABLE ${schema}.control_events
      ADD CONSTRAINT control_events_topic_check
      CHECK (topic IN ('tickets','verification','administration','welcome','inbox','voice','discord'));
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.welcome_settings (
      guild_id BIGINT PRIMARY KEY,
      public_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      public_channel_id BIGINT,
      public_message_type TEXT NOT NULL DEFAULT 'embed'
        CHECK (public_message_type IN ('text','embed')),
      public_content TEXT NOT NULL DEFAULT '',
      public_embed JSONB NOT NULL DEFAULT '{}'::jsonb,
      dm_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      dm_message_type TEXT NOT NULL DEFAULT 'embed'
        CHECK (dm_message_type IN ('text','embed')),
      dm_content TEXT NOT NULL DEFAULT '',
      dm_embed JSONB NOT NULL DEFAULT '{}'::jsonb,
      configured_by BIGINT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.discord_actions (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      bot_client_id BIGINT,
      actor_id BIGINT,
      action_type TEXT NOT NULL,
      target_user_id BIGINT,
      channel_id BIGINT,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','processing','completed','failed')),
      result JSONB NOT NULL DEFAULT '{}'::jsonb,
      error_message TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS discord_actions_pending_idx
    ON ${schema}.discord_actions (guild_id, bot_client_id, status, created_at ASC);
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS discord_actions_history_idx
    ON ${schema}.discord_actions (guild_id, action_type, created_at DESC);
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.voice_settings (
      guild_id BIGINT PRIMARY KEY,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      creator_channel_id BIGINT,
      creator_channel_name TEXT NOT NULL DEFAULT '➕・crear-vc',
      panel_channel_id BIGINT,
      panel_channel_name TEXT NOT NULL DEFAULT '🎛️・panel-vc',
      category_id BIGINT,
      default_channel_name TEXT NOT NULL DEFAULT '🔊・{display_name}',
      default_user_limit INTEGER NOT NULL DEFAULT 0 CHECK (default_user_limit BETWEEN 0 AND 99),
      max_user_limit INTEGER NOT NULL DEFAULT 10 CHECK (max_user_limit BETWEEN 0 AND 99),
      default_private BOOLEAN NOT NULL DEFAULT FALSE,
      empty_delete_delay_seconds INTEGER NOT NULL DEFAULT 10 CHECK (empty_delete_delay_seconds BETWEEN 0 AND 3600),
      max_channels_global INTEGER NOT NULL DEFAULT 50 CHECK (max_channels_global BETWEEN 1 AND 500),
      max_channels_per_user INTEGER NOT NULL DEFAULT 1 CHECK (max_channels_per_user BETWEEN 1 AND 10),
      default_creation_cooldown_seconds INTEGER NOT NULL DEFAULT 60 CHECK (default_creation_cooldown_seconds BETWEEN 0 AND 86400),
      owner_permissions JSONB NOT NULL DEFAULT '{"rename":true,"limit":true,"privacy":true,"allow":true,"block":true,"invite":true,"kick":true,"transfer":true,"region":false,"delete":true}'::jsonb,
      panel_message JSONB NOT NULL DEFAULT '{"type":"embed","content":"","embed":{"title":"🎧 CONTROL DE TU CANAL DE VOZ","description":"Administra tu canal temporal de forma privada.","color":"#E77A18","footer":"VEXEN • Voz temporal"},"buttonLabel":"Administrar mi VC","buttonEmoji":"🎛️","buttonStyle":"primary"}'::jsonb,
      panel_message_id BIGINT,
      owner_info_dm_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      owner_info_message JSONB NOT NULL DEFAULT '{"type":"embed","content":"","embed":{"title":"🎧 TU CANAL DE VOZ FUE CREADO","description":"Consulta tus límites y permisos efectivos desde el panel VC.","color":"#E77A18","footer":"VEXEN • Voz temporal"}}'::jsonb,
      configured_by BIGINT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.voice_role_rules (
      guild_id BIGINT NOT NULL,
      role_id BIGINT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      can_create BOOLEAN NOT NULL DEFAULT TRUE,
      cooldown_seconds INTEGER CHECK (cooldown_seconds BETWEEN 0 AND 86400),
      max_user_limit INTEGER CHECK (max_user_limit BETWEEN 0 AND 99),
      max_channels_per_user INTEGER CHECK (max_channels_per_user BETWEEN 1 AND 10),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, role_id)
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.temporary_voice_channels (
      guild_id BIGINT NOT NULL,
      channel_id BIGINT PRIMARY KEY,
      owner_user_id BIGINT NOT NULL,
      user_limit INTEGER NOT NULL DEFAULT 0,
      member_count INTEGER NOT NULL DEFAULT 0 CHECK (member_count BETWEEN 0 AND 999),
      private BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await client.query(`
    ALTER TABLE ${schema}.temporary_voice_channels
      ADD COLUMN IF NOT EXISTS member_count INTEGER NOT NULL DEFAULT 0;
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS temporary_voice_owner_idx
    ON ${schema}.temporary_voice_channels (guild_id, owner_user_id);
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.temporary_voice_permissions (
      guild_id BIGINT NOT NULL,
      channel_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      permission_type TEXT NOT NULL CHECK (permission_type IN ('allowed','trusted','blocked')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, channel_id, user_id, permission_type)
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.voice_cooldowns (
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      last_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id)
    );
  `);

  /*
   * V4.6+: Tickets y Verificación ya no crean tablas de dominio dentro
   * del esquema general. Las tablas V4.5 existentes se conservan solo
   * como fuente de migración y pueden retirarse posteriormente.
   */

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.audit_log_dispatch_state (
      guild_id BIGINT NOT NULL,
      source TEXT NOT NULL
        CHECK (
          source IN (
            'audit',
            'member_action',
            'embed_action'
          )
        ),
      last_record_id BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, source)
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schema}.audit_logs (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT,
      actor_id BIGINT,
      action TEXT NOT NULL,
      target_type TEXT,
      target_id TEXT,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS audit_logs_guild_created_idx
    ON ${schema}.audit_logs (guild_id, created_at DESC);
  `);


  /* =========================================================
     VEXEN DOMAINS
     Tickets y Verificación usan esquemas propios. Los esquemas
     temporales solo pueden actuar como fuente de migración.
     ========================================================= */
  const tickets = quoteIdentifier(ticketsSchema);
  const verification = quoteIdentifier(verificationSchema);

  await client.query(`CREATE SCHEMA IF NOT EXISTS ${tickets};`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${tickets}.settings (
      guild_id BIGINT PRIMARY KEY,
      parent_category_id BIGINT,
      panel_channel_id BIGINT,
      panel_message_id BIGINT,
      log_channel_id BIGINT,
      selector_delete_after_seconds INTEGER NOT NULL DEFAULT 120
        CHECK (selector_delete_after_seconds BETWEEN 15 AND 900),
      configured_by BIGINT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${tickets}.categories (
      guild_id BIGINT NOT NULL,
      category_key TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      emoji TEXT,
      staff_role_id BIGINT NOT NULL,
      access_role_id BIGINT,
      configured_by BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, category_key),
      CHECK (category_key ~ '^[a-z0-9_-]{1,32}$'),
      CHECK (length(btrim(name)) BETWEEN 1 AND 80),
      CHECK (length(btrim(description)) BETWEEN 1 AND 100)
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${tickets}.panel_config (
      guild_id BIGINT PRIMARY KEY,
      pre_message TEXT,
      embed_title TEXT NOT NULL DEFAULT 'VEXEN • CENTRO DE SOPORTE',
      embed_description TEXT NOT NULL DEFAULT 'Pulsa **Abrir ticket** para consultar las categorías de soporte disponibles para tu cuenta.',
      embed_color INTEGER NOT NULL DEFAULT 5793266,
      author_text TEXT,
      footer_text TEXT NOT NULL DEFAULT 'VEXEN • Soporte privado y organizado',
      thumbnail_url TEXT,
      image_url TEXT,
      button_label TEXT NOT NULL DEFAULT 'Abrir ticket',
      button_emoji TEXT DEFAULT '🎫',
      button_style TEXT NOT NULL DEFAULT 'primary'
        CHECK (button_style IN ('primary','secondary','success','danger')),
      configured_by BIGINT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${tickets}.tickets (
      ticket_id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      category_key TEXT NOT NULL,
      category_name TEXT NOT NULL,
      staff_role_id BIGINT NOT NULL,
      channel_id BIGINT UNIQUE,
      status TEXT NOT NULL DEFAULT 'opening'
        CHECK (status IN ('opening','open','closed','failed')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      closed_at TIMESTAMPTZ,
      closed_by BIGINT,
      close_outcome TEXT,
      close_note TEXT,
      staff_response_at TIMESTAMPTZ,
      resolution_prompt_sent BOOLEAN NOT NULL DEFAULT FALSE
    );
  `);
  await client.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS tickets_one_active_per_user
    ON ${tickets}.tickets (guild_id, user_id)
    WHERE status IN ('opening','open');
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS tickets_guild_status_idx
    ON ${tickets}.tickets (guild_id, status, updated_at DESC);
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${tickets}.messages (
      id BIGSERIAL PRIMARY KEY,
      ticket_id BIGINT NOT NULL REFERENCES ${tickets}.tickets(ticket_id) ON DELETE CASCADE,
      guild_id BIGINT NOT NULL,
      discord_message_id BIGINT UNIQUE,
      author_id BIGINT,
      author_name TEXT NOT NULL,
      avatar_url TEXT,
      author_kind TEXT NOT NULL DEFAULT 'user'
        CHECK (author_kind IN ('user','staff','system')),
      origin TEXT NOT NULL DEFAULT 'discord'
        CHECK (origin IN ('discord','control','system')),
      content TEXT NOT NULL DEFAULT '',
      attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
      reply_to_discord_message_id BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS messages_ticket_idx
    ON ${tickets}.messages (ticket_id, created_at ASC, id ASC);
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${tickets}.actions (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      actor_id BIGINT NOT NULL,
      action_type TEXT NOT NULL
        CHECK (action_type IN ('send_message','close_ticket','publish_panel')),
      ticket_id BIGINT,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','processing','completed','failed')),
      result JSONB NOT NULL DEFAULT '{}'::jsonb,
      error_message TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS actions_pending_idx
    ON ${tickets}.actions (status, created_at ASC);
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${tickets}.migration_state (
      migration_key TEXT PRIMARY KEY,
      details JSONB NOT NULL DEFAULT '{}'::jsonb,
      completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  /* Solo se migra CONFIGURACIÓN de Tickets. Nunca historial/conversaciones. */
  await client.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM ${tickets}.migration_state WHERE migration_key = 'legacy_ticket_config_v1'
      ) THEN
        /* La configuración V4.5 de CONTROL es prioritaria si existe.
           VEXMOD_TEMP queda únicamente como fallback de migración. */
        IF to_regclass('${activeSchema}.ticket_settings') IS NOT NULL THEN
          INSERT INTO ${tickets}.settings (
            guild_id,parent_category_id,panel_channel_id,panel_message_id,
            log_channel_id,selector_delete_after_seconds,configured_by,updated_at
          )
          SELECT guild_id,parent_category_id,panel_channel_id,panel_message_id,
                 log_channel_id,selector_delete_after_seconds,configured_by,updated_at
          FROM ${schema}.ticket_settings
          ON CONFLICT (guild_id) DO NOTHING;
        ELSIF to_regclass('vexmod_temp_tickets.settings') IS NOT NULL THEN
          INSERT INTO ${tickets}.settings (
            guild_id,parent_category_id,panel_channel_id,panel_message_id,
            log_channel_id,selector_delete_after_seconds,configured_by,updated_at
          )
          SELECT guild_id,parent_category_id,panel_channel_id,panel_message_id,
                 log_channel_id,selector_delete_after_seconds,configured_by,updated_at
          FROM vexmod_temp_tickets.settings
          ON CONFLICT (guild_id) DO NOTHING;
        END IF;

        IF to_regclass('${activeSchema}.ticket_categories') IS NOT NULL THEN
          INSERT INTO ${tickets}.categories (
            guild_id,category_key,name,description,emoji,staff_role_id,
            access_role_id,configured_by,created_at,updated_at
          )
          SELECT guild_id,category_key,name,description,emoji,staff_role_id,
                 access_role_id,configured_by,created_at,updated_at
          FROM ${schema}.ticket_categories
          ON CONFLICT (guild_id,category_key) DO NOTHING;
        ELSIF to_regclass('vexmod_temp_tickets.categories') IS NOT NULL THEN
          INSERT INTO ${tickets}.categories (
            guild_id,category_key,name,description,emoji,staff_role_id,
            access_role_id,configured_by,created_at,updated_at
          )
          SELECT guild_id,category_key,name,description,emoji,staff_role_id,
                 access_role_id,configured_by,created_at,updated_at
          FROM vexmod_temp_tickets.categories
          ON CONFLICT (guild_id,category_key) DO NOTHING;
        END IF;

        INSERT INTO ${tickets}.migration_state (migration_key,details)
        VALUES ('legacy_ticket_config_v1', jsonb_build_object('historyImported', false))
        ON CONFLICT DO NOTHING;
      END IF;
    END $$;
  `);

  await client.query(`CREATE SCHEMA IF NOT EXISTS ${verification};`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${verification}.role_transfers (
      guild_id BIGINT NOT NULL,
      onboarding_role_id BIGINT NOT NULL,
      verified_role_id BIGINT NOT NULL,
      name TEXT NOT NULL,
      configured_by BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id,onboarding_role_id),
      UNIQUE (guild_id,verified_role_id),
      CHECK (onboarding_role_id <> verified_role_id)
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${verification}.role_transfer_extras (
      guild_id BIGINT NOT NULL,
      onboarding_role_id BIGINT NOT NULL,
      extra_role_id BIGINT NOT NULL,
      configured_by BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id,onboarding_role_id,extra_role_id),
      FOREIGN KEY (guild_id,onboarding_role_id)
        REFERENCES ${verification}.role_transfers(guild_id,onboarding_role_id) ON DELETE CASCADE
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${verification}.additional_roles (
      guild_id BIGINT NOT NULL,
      role_id BIGINT NOT NULL,
      configured_by BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id,role_id)
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${verification}.settings (
      guild_id BIGINT PRIMARY KEY,
      verification_log_channel_id BIGINT,
      panel_channel_id BIGINT,
      panel_message_id BIGINT,
      configured_by BIGINT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${verification}.panel_config (
      guild_id BIGINT PRIMARY KEY,
      pre_message TEXT,
      embed_title TEXT NOT NULL DEFAULT 'VEXEN • CENTRO DE VERIFICACIÓN',
      embed_description TEXT NOT NULL DEFAULT 'Completa tu acceso a VEXEN pulsando el botón **Verificar**.',
      embed_color INTEGER NOT NULL DEFAULT 5793266,
      author_text TEXT,
      footer_text TEXT NOT NULL DEFAULT 'VEXEN • Seguridad, confianza y comunidad',
      thumbnail_url TEXT,
      image_url TEXT,
      button_label TEXT NOT NULL DEFAULT 'Verificar',
      button_emoji TEXT DEFAULT '✅',
      button_style TEXT NOT NULL DEFAULT 'success'
        CHECK (button_style IN ('primary','secondary','success','danger')),
      configured_by BIGINT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${verification}.events (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      username TEXT,
      display_name TEXT,
      avatar_url TEXT,
      status TEXT NOT NULL CHECK (status IN ('success','failed')),
      source TEXT NOT NULL DEFAULT 'discord' CHECK (source IN ('discord','control','direct_access')),
      actor_id BIGINT,
      chosen_role_ids BIGINT[] NOT NULL DEFAULT ARRAY[]::BIGINT[],
      assigned_role_ids BIGINT[] NOT NULL DEFAULT ARRAY[]::BIGINT[],
      failed_role_ids BIGINT[] NOT NULL DEFAULT ARRAY[]::BIGINT[],
      reason TEXT,
      forced BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS events_guild_idx
    ON ${verification}.events (guild_id,created_at DESC);
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${verification}.direct_access (
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      remove_onboarding_roles BOOLEAN NOT NULL DEFAULT TRUE,
      configured_by BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id,user_id)
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${verification}.direct_access_roles (
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      role_id BIGINT NOT NULL,
      configured_by BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id,user_id,role_id),
      FOREIGN KEY (guild_id,user_id)
        REFERENCES ${verification}.direct_access(guild_id,user_id) ON DELETE CASCADE
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${verification}.actions (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      actor_id BIGINT NOT NULL,
      action_type TEXT NOT NULL CHECK (action_type IN ('publish_panel','verify_user','apply_direct_access')),
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','completed','failed')),
      result JSONB NOT NULL DEFAULT '{}'::jsonb,
      error_message TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS actions_pending_idx
    ON ${verification}.actions (status,created_at ASC);
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${verification}.migration_state (
      migration_key TEXT PRIMARY KEY,
      details JSONB NOT NULL DEFAULT '{}'::jsonb,
      completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  /* Conserva solo configuración VEXEN previa. Nunca lee el bot temporal de verificación. */
  await client.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM ${verification}.migration_state WHERE migration_key = 'legacy_verification_config_v1'
      ) THEN
        IF to_regclass('${activeSchema}.verification_role_transfers') IS NOT NULL THEN
          INSERT INTO ${verification}.role_transfers
          SELECT * FROM ${schema}.verification_role_transfers
          ON CONFLICT (guild_id,onboarding_role_id) DO NOTHING;
        END IF;

        IF to_regclass('${activeSchema}.verification_role_transfer_extras') IS NOT NULL THEN
          INSERT INTO ${verification}.role_transfer_extras
          SELECT * FROM ${schema}.verification_role_transfer_extras
          ON CONFLICT DO NOTHING;
        END IF;

        IF to_regclass('${activeSchema}.verification_additional_roles') IS NOT NULL THEN
          INSERT INTO ${verification}.additional_roles
          SELECT * FROM ${schema}.verification_additional_roles
          ON CONFLICT DO NOTHING;
        END IF;

        IF to_regclass('${activeSchema}.verification_settings') IS NOT NULL THEN
          INSERT INTO ${verification}.settings (
            guild_id,verification_log_channel_id,panel_channel_id,panel_message_id,configured_by,updated_at
          )
          SELECT guild_id,verification_log_channel_id,panel_channel_id,panel_message_id,configured_by,updated_at
          FROM ${schema}.verification_settings
          ON CONFLICT (guild_id) DO NOTHING;
        END IF;

        INSERT INTO ${verification}.migration_state (migration_key,details)
        VALUES ('legacy_verification_config_v1', jsonb_build_object('eventsImported', false))
        ON CONFLICT DO NOTHING;
      END IF;
    END $$;
  `);
}

export async function initializeDatabase(): Promise<Pool> {
  if (pool) {
    return pool;
  }

  const databaseUrl = requireEnvironmentVariable("DATABASE_URL");

  activeSchema = validateSchemaName(
    process.env.DATABASE_SCHEMA?.trim() || "vexen"
  );

  ticketsSchema = validateSchemaName(
    process.env.VEXEN_TICKETS_SCHEMA?.trim() || "vexen_tickets"
  );

  verificationSchema = validateSchemaName(
    process.env.VEXEN_VERIFICATION_SCHEMA?.trim() || "vexen_verification"
  );

  const sslEnabled =
    process.env.DATABASE_SSL?.trim().toLowerCase() !== "false";

  pool = new Pool({
    connectionString: databaseUrl,
    min: 1,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    ssl: sslEnabled
      ? {
          rejectUnauthorized: false
        }
      : undefined
  });

  pool.on("error", (error) => {
    console.error(
      "[VEXEN DATABASE] Error inesperado en PostgreSQL:",
      error
    );
  });

  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await runSchemaMigration(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    await pool.end();
    pool = null;
    throw error;
  } finally {
    client.release();
  }

  console.log(
    `[VEXEN DATABASE] PostgreSQL conectado. Esquemas: ${activeSchema}, ${ticketsSchema}, ${verificationSchema}`
  );

  return pool;
}

export async function closeDatabase(): Promise<void> {
  if (!pool) {
    return;
  }

  await pool.end();
  pool = null;

  console.log("[VEXEN DATABASE] Conexión cerrada.");
}

export async function isGuildWhitelisted(
  guildId: string
): Promise<boolean> {
  const database = getDatabasePool();
  const schema = getSchemaIdentifier();

  const result = await database.query(
    `
      SELECT enabled, expires_at
      FROM ${schema}.whitelist
      WHERE guild_id = $1
      LIMIT 1
    `,
    [guildId]
  );

  const row = result.rows[0] as
    | {
        enabled: boolean;
        expires_at: Date | string | null;
      }
    | undefined;

  if (!row?.enabled) {
    return false;
  }

  if (row.expires_at) {
    const expiration = new Date(row.expires_at).getTime();

    if (Number.isFinite(expiration) && expiration <= Date.now()) {
      return false;
    }
  }

  return true;
}

export async function addWhitelistedGuild(input: {
  guildId: string;
  guildName?: string | null;
  licensedBy?: string | null;
}): Promise<void> {
  const database = getDatabasePool();
  const schema = getSchemaIdentifier();

  await database.query(
    `
      INSERT INTO ${schema}.whitelist (
        guild_id,
        guild_name,
        enabled,
        licensed_by,
        licensed_at,
        updated_at
      )
      VALUES ($1, $2, TRUE, $3, NOW(), NOW())
      ON CONFLICT (guild_id)
      DO UPDATE SET
        guild_name = EXCLUDED.guild_name,
        enabled = TRUE,
        licensed_by = COALESCE(
          EXCLUDED.licensed_by,
          ${schema}.whitelist.licensed_by
        ),
        updated_at = NOW()
    `,
    [
      input.guildId,
      input.guildName ?? null,
      input.licensedBy ?? null
    ]
  );
}

export async function removeWhitelistedGuild(
  guildId: string
): Promise<void> {
  const database = getDatabasePool();
  const schema = getSchemaIdentifier();
  const client = await database.connect();

  try {
    await client.query("BEGIN");

    await client.query(
      `DELETE FROM ${schema}.allowed_roles WHERE guild_id = $1`,
      [guildId]
    );

    await client.query(
      `DELETE FROM ${schema}.allowed_users WHERE guild_id = $1`,
      [guildId]
    );

    await client.query(
      `DELETE FROM ${schema}.linked_channels WHERE guild_id = $1`,
      [guildId]
    );

    await client.query(
      `DELETE FROM ${schema}.cleanup_channels WHERE guild_id = $1`,
      [guildId]
    );

    await client.query(
      `DELETE FROM ${schema}.cleanup_actions WHERE guild_id = $1`,
      [guildId]
    );

    await client.query(
      `DELETE FROM ${schema}.guild_settings WHERE guild_id = $1`,
      [guildId]
    );

    await client.query(
      `DELETE FROM ${schema}.autoroles WHERE guild_id = $1`,
      [guildId]
    );

    await client.query(
      `DELETE FROM ${schema}.reaction_roles WHERE guild_id = $1`,
      [guildId]
    );

    await client.query(
      `DELETE FROM ${schema}.whitelist WHERE guild_id = $1`,
      [guildId]
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listWhitelistedGuilds(): Promise<string[]> {
  const database = getDatabasePool();
  const schema = getSchemaIdentifier();

  const result = await database.query(
    `
      SELECT guild_id
      FROM ${schema}.whitelist
      WHERE enabled = TRUE
      ORDER BY created_at ASC
    `
  );

  return result.rows.map(
    (row: { guild_id: string }) => String(row.guild_id)
  );
}

export async function addAuditLog(input: {
  guildId?: string | null;
  actorId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const database = getDatabasePool();
  const schema = getSchemaIdentifier();

  await database.query(
    `
      INSERT INTO ${schema}.audit_logs (
        guild_id,
        actor_id,
        action,
        target_type,
        target_id,
        metadata
      )
      VALUES ($1, $2, $3, $4, $5, $6::jsonb)
    `,
    [
      input.guildId ?? null,
      input.actorId ?? null,
      input.action,
      input.targetType ?? null,
      input.targetId ?? null,
      JSON.stringify(input.metadata ?? {})
    ]
  );
}


function notificationMetadata(input: {
  topic: "tickets" | "verification" | "administration" | "welcome" | "inbox" | "voice" | "discord";
  entityId?: string | null;
  eventType: string;
  payload?: Record<string, unknown>;
}): {
  title: string;
  body: string;
  targetPermission: string;
  important: boolean;
} | null {
  const id = input.entityId ?? "";
  const payload = input.payload ?? {};

  if (input.topic === "tickets") {
    if (input.eventType === "ticket_opened") {
      return {
        title: id ? `Nuevo ticket #${id}` : "Nuevo ticket",
        body: "Se abrió una nueva solicitud de soporte.",
        targetPermission: "tickets.view",
        important: true
      };
    }
    if (input.eventType === "message_created" && payload.origin === "discord") {
      return {
        title: id ? `Nuevo mensaje · Ticket #${id}` : "Nuevo mensaje de ticket",
        body: "Hay un mensaje nuevo esperando revisión en la bandeja.",
        targetPermission: "tickets.view",
        important: true
      };
    }
    if (input.eventType === "ticket_closed") {
      return {
        title: id ? `Ticket #${id} cerrado` : "Ticket cerrado",
        body: "La conversación fue marcada como cerrada.",
        targetPermission: "tickets.view",
        important: false
      };
    }
    if (input.eventType === "ticket_failed" || input.eventType === "action_failed") {
      return {
        title: id ? `Incidencia · Ticket #${id}` : "Incidencia en Tickets",
        body: String(payload.reason ?? payload.message ?? "Una acción de Tickets no pudo completarse."),
        targetPermission: "tickets.view",
        important: true
      };
    }
    return null;
  }

  if (input.topic === "verification") {
    if (input.eventType === "verification_completed") {
      const failed = String(payload.status ?? "") === "failed";
      return {
        title: failed ? "Verificación fallida" : "Verificación completada",
        body: id
          ? `Usuario ${id}${payload.forced ? " · transferencia forzada" : ""}.`
          : "Se registró una verificación.",
        targetPermission: "verification.view",
        important: failed
      };
    }
    if (input.eventType === "action_failed") {
      return {
        title: "Error de Verificación",
        body: String(payload.message ?? "Una acción de Verificación no pudo completarse."),
        targetPermission: "verification.view",
        important: true
      };
    }
    return null;
  }

  if (input.topic === "administration" && input.eventType.includes("failed")) {
    return {
      title: "Acción administrativa fallida",
      body: String(payload.message ?? "Una operación administrativa no pudo completarse."),
      targetPermission: "administration.view",
      important: true
    };
  }

  if (input.topic === "welcome") {
    return {
      title: input.eventType.includes("failed") ? "Incidencia de bienvenida" : "Bienvenida actualizada",
      body: String(payload.message ?? payload.reason ?? "El módulo de bienvenida registró una actualización."),
      targetPermission: "welcome.view",
      important: input.eventType.includes("failed")
    };
  }

  if (input.topic === "inbox") {
    return {
      title: input.eventType.includes("failed") ? "Inbox no enviado" : "Inbox enviado",
      body: String(payload.message ?? (id ? `Destinatario ${id}.` : "Se registró una acción de Inbox.")),
      targetPermission: "inbox.view",
      important: input.eventType.includes("failed")
    };
  }

  if (input.topic === "voice") {
    return {
      title: input.eventType.includes("failed") ? "Incidencia de voz temporal" : "Voz temporal",
      body: String(payload.message ?? payload.reason ?? "El sistema de voz temporal registró una actualización."),
      targetPermission: "voice.view",
      important: input.eventType.includes("failed")
    };
  }

  return null;
}

export async function addControlEvent(input: {
  guildId: string;
  topic: "tickets" | "verification" | "administration" | "welcome" | "inbox" | "voice" | "discord";
  entityId?: string | null;
  eventType: string;
  payload?: Record<string, unknown>;
}): Promise<string> {
  const database = getDatabasePool();
  const schema = getSchemaIdentifier();
  const payload = input.payload ?? {};
  const result = await database.query<{ id: string }>(
    `
      INSERT INTO ${schema}.control_events (
        guild_id, topic, entity_id, event_type, payload
      ) VALUES ($1, $2, $3, $4, $5::jsonb)
      RETURNING id::TEXT
    `,
    [
      input.guildId,
      input.topic,
      input.entityId ?? null,
      input.eventType,
      JSON.stringify(payload)
    ]
  );

  const notification = notificationMetadata(input);
  if (notification) {
    await database.query(
      `
        INSERT INTO ${schema}.control_notifications (
          guild_id,
          topic,
          entity_id,
          event_type,
          title,
          body,
          target_permission,
          payload
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
      `,
      [
        input.guildId,
        input.topic,
        input.entityId ?? null,
        input.eventType,
        notification.title,
        notification.body,
        notification.targetPermission,
        JSON.stringify({
          ...payload,
          important: notification.important,
          controlEventId: result.rows[0]?.id ?? null
        })
      ]
    );
  }

  const eventId = result.rows[0]?.id ?? "0";
  await database.query(
    `SELECT pg_notify('vexen_control_events', $1)`,
    [JSON.stringify({ guildId: input.guildId, eventId, topic: input.topic })]
  ).catch(() => undefined);

  return eventId;
}
