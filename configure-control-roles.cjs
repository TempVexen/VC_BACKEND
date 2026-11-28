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
    process.env.MAIN_GUILD_ID;

  const roleIds = [
    "1519851712112758804",
    "1519851788784767228",
    "1519851839229530202",
    "1535750866475155456",
    "1519852235155312823",
    "1519852207674232914",
    "1519852174207750275",
    "1534411694523023400",
    "1530999495750582452"
  ];

  for (const roleId of roleIds) {
    await pool.query(`
      INSERT INTO ${schema}.allowed_roles (
        guild_id,
        role_id
      )
      VALUES ($1, $2)
      ON CONFLICT (guild_id, role_id)
      DO NOTHING
    `, [
      guildId,
      roleId
    ]);
  }

  const result = await pool.query(`
    SELECT
      ar.role_id,
      gr.name,
      gr.position
    FROM ${schema}.allowed_roles ar
    LEFT JOIN ${schema}.guild_roles gr
      ON gr.guild_id = ar.guild_id
     AND gr.role_id = ar.role_id
    WHERE ar.guild_id = $1
    ORDER BY gr.position DESC
  `, [
    guildId
  ]);

  console.table(result.rows);

  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
