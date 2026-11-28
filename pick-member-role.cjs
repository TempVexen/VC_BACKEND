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
  const members = await pool.query(`
    SELECT
      user_id,
      display_name,
      bot
    FROM ${schema}.guild_members
    WHERE bot = FALSE
    ORDER BY display_name ASC
    LIMIT 10
  `);

  const roles = await pool.query(`
    SELECT
      role_id,
      name,
      position,
      managed
    FROM ${schema}.guild_roles
    WHERE managed = FALSE
    ORDER BY position ASC
    LIMIT 20
  `);

  console.log("\nMIEMBROS:\n");
  console.table(members.rows);

  console.log("\nROLES:\n");
  console.table(roles.rows);

  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
