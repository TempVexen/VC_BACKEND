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
  await pool.query(`
    ALTER TABLE ${schema}.staff_sessions
    ALTER COLUMN expires_at DROP NOT NULL
  `);

  await pool.query(`
    UPDATE ${schema}.staff_sessions
    SET expires_at = NULL
    WHERE revoked_at IS NULL
  `);

  console.log("Sesiones configuradas sin vencimiento.");
  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
