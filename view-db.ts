import { createDatabase } from "./src/db";
import { loadConfig } from "./src/config";

async function main() {
  const db = createDatabase(loadConfig().databaseUrl);
  try {
    const result = await db.query(`
      SELECT user_id, pg_column_size(snapshot) AS size, updated_at
      FROM progress ORDER BY updated_at DESC
    `);
    console.table(result.rows.map((row) => ({
      userId: row.user_id,
      bytes: row.size,
      updatedAt: new Date(Number(row.updated_at)).toISOString(),
    })));
  } finally {
    await db.end();
  }
}

main().catch((error) => {
  console.error("Database inspection failed", { code: error.code });
  process.exitCode = 1;
});
