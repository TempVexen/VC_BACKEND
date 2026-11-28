require("dotenv").config({ path: "apps/api/.env" });

const {
  getDatabaseSchema,
  getDatabaseSchemaIdentifier
} = require("./database-schema.cjs");

const databaseSchema = getDatabaseSchema();
const schema = getDatabaseSchemaIdentifier();

const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false
  }
});

async function main() {
  const result = await pool.query(`
    SELECT
      guild_id,
      user_id,
      username,
      display_name,
      created_at,
      last_seen_at,
      expires_at,
      revoked_at
    FROM ${schema}.staff_sessions
    ORDER BY created_at DESC
    LIMIT 10
  `);

  console.table(result.rows);
  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
