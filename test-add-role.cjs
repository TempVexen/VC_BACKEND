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
    INSERT INTO ${schema}.member_actions (
      guild_id,
      action_type,
      target_user_id,
      role_id,
      status
    )
    VALUES (
      '1516337358969114675',
      'member_role_add',
      '467165236252639232',
      '1536193620556644432',
      'pending'
    )
    RETURNING
      id,
      guild_id,
      action_type,
      target_user_id,
      role_id,
      status,
      created_at
  `);

  console.table(result.rows);

  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
