import express, { ErrorRequestHandler } from "express";
import cors from "cors";
import type { Pool } from "pg";
import type { Config } from "./config";
import { createProgressRouter } from "./routers/progress";
import { createAuth } from "./auth";

export function createApp(config: Config, db: Pool) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.get("/health", (_req, res) => res.json({ status: "ok" }));
  app.get("/ready", async (_req, res) => {
    try {
      await db.query("SELECT 1");
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "unavailable" });
    }
  });

  app.use(cors({
    origin: config.corsOrigins,
    methods: ["GET", "POST", "PUT", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }));

  const auth = createAuth(db, config);
  app.use("/api/auth", express.json({ limit: "8kb" }), auth.router);
  app.use("/api", auth.requireAuth);

  app.use(express.json({ limit: "5mb" }));
  app.use("/api/progress", createProgressRouter(db));
  app.use((_req, res) => res.status(404).json({ message: "Not found" }));

  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error.type === "entity.too.large") {
      res.status(413).json({ message: "Request body is too large" });
    } else if (error.type === "entity.parse.failed") {
      res.status(400).json({ message: "Invalid JSON" });
    } else if (error.status === 400) {
      res.status(400).json({ message: "Bad request" });
    } else if (error.status === 415) {
      res.status(415).json({ message: "Unsupported content encoding or charset" });
    } else if (error.status === 503) {
      res.setHeader("Retry-After", "1");
      res.status(503).json({ message: "Server is busy; try again shortly" });
    } else {
      console.error("Request failed", { name: error.name, code: error.code });
      res.status(500).json({ message: "Internal server error" });
    }
  };
  app.use(handleError);
  return app;
}
