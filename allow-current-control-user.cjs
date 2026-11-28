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
  const guildId =
    "1516337358969114675";

  const userId =
    "1340826758009716899";

  await pool.query(`
    INSERT INTO ${schema}.allowed_users (
      guild_id,
      user_id
    )
    VALUES ($1, $2)
    ON CONFLICT (guild_id, user_id)
    DO NOTHING
  `, [
    guildId,
    userId
  ]);

  const result = await pool.query(`
    SELECT
      guild_id,
      user_id,
      created_at
    FROM ${schema}.allowed_users
    WHERE guild_id = $1
      AND user_id = $2
  `, [
    guildId,
    userId
  ]);

  console.table(result.rows);

  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
