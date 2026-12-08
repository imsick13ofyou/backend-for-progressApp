import { createApp } from "./app";
import { loadConfig } from "./config";
import { createDatabase, initializeDatabase } from "./db";

async function main() {
  const config = loadConfig();
  const db = createDatabase(config.databaseUrl);
  let app;
  try {
    await initializeDatabase(db);
    app = createApp(config, db);
  } catch (error) {
    await db.end();
    throw error;
  }
  const server = app.listen(config.port, config.host, () => {
    console.log(`Backend listening on ${config.host}:${config.port}`);
  });
  server.on("error", (error) => {
    console.error("HTTP server failed", { code: (error as NodeJS.ErrnoException).code });
    void db.end().finally(() => { process.exitCode = 1; });
  });

  let stopping = false;
  function shutdown(signal: string) {
    if (stopping) return;
    stopping = true;
    console.log(`Received ${signal}; shutting down`);
    const deadline = setTimeout(() => {
      server.closeAllConnections();
      process.exit(1);
    }, 10_000);
    deadline.unref();
    server.close(() => {
      void db.end().then(() => {
        clearTimeout(deadline);
        process.exitCode = 0;
      }).catch(() => process.exit(1));
    });
  }
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((error) => {
  console.error("Startup failed", { name: error.name, code: error.code, message: error.code ? "Database connection or initialization failed" : error.message });
  process.exitCode = 1;
});
