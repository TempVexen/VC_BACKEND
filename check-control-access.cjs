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
  const users = await pool.query(`
    SELECT guild_id, user_id, created_at
    FROM ${schema}.allowed_users
    ORDER BY created_at
  `);

  const roles = await pool.query(`
    SELECT
      ar.guild_id,
      ar.role_id,
      gr.name AS role_name,
      gr.position
    FROM ${schema}.allowed_roles ar
    LEFT JOIN ${schema}.guild_roles gr
      ON gr.guild_id = ar.guild_id
     AND gr.role_id = ar.role_id
    ORDER BY gr.position DESC NULLS LAST
  `);

  console.log("ALLOWED USERS");
  console.table(users.rows);

  console.log("ALLOWED ROLES");
  console.table(roles.rows);

  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
