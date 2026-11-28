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
      column_name,
      data_type,
      is_nullable
    FROM information_schema.columns
    WHERE table_schema = '${databaseSchema}'
      AND table_name = 'staff_sessions'
    ORDER BY ordinal_position
  `);

  console.table(result.rows);
  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
