"use strict";

function getDatabaseSchema() {
  const schema =
    process.env.DATABASE_SCHEMA?.trim() || "vexen";

  if (!/^[a-z_][a-z0-9_]*$/i.test(schema)) {
    throw new Error(
      "DATABASE_SCHEMA contiene caracteres no permitidos."
    );
  }

  return schema.toLowerCase();
}

function getDatabaseSchemaIdentifier() {
  const schema = getDatabaseSchema();

  return `"${schema.replaceAll('"', '""')}"`;
}

module.exports = {
  getDatabaseSchema,
  getDatabaseSchemaIdentifier
};
