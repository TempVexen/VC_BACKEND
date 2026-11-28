require("dotenv").config({ path: "apps/api/.env" });

const {
  getDatabaseSchema,
  getDatabaseSchemaIdentifier
} = require("./database-schema.cjs");

const databaseSchema = getDatabaseSchema();
const schema = getDatabaseSchemaIdentifier();

const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL
});

async function main() {
  const result = await pool.query(`
    SELECT
      id,
      action_type,
      target_user_id,
      role_id,
      status,
      error_message,
      started_at,
      completed_at
    FROM ${schema}.member_actions
    ORDER BY id DESC
    LIMIT 5
  `);

  console.table(result.rows);

  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
