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
      m.user_id,
      m.display_name,
      m.role_ids,
      r.role_id,
      r.name,
      r.position,
      r.managed,
      (r.role_id = ANY(m.role_ids)) AS currently_has_role
    FROM ${schema}.guild_members m
    CROSS JOIN ${schema}.guild_roles r
    WHERE m.user_id = '467165236252639232'
      AND r.role_id IN (
        '1536068651227021342',
        '1536034105047781397',
        '1536034364712820846',
        '1536034295578370101',
        '1536068165455577226',
        '1534407493877235823'
      )
    ORDER BY r.position ASC
  `);

  console.table(result.rows);

  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
