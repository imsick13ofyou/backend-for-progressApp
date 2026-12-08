import { Router } from "express";
import type { Pool } from "pg";

export function createProgressRouter(db: Pool): Router {
  const router = Router();

  router.param("userId", (_req, res, next, userId: string) => {
    if (!userId.trim() || userId.length > 255) {
      res.status(400).json({ message: "userId must contain between 1 and 255 characters" });
      return;
    }
    if (userId !== res.locals.user.id) {
      res.status(403).json({ message: "Access denied" });
      return;
    }
    next();
  });

  router.get(["/", "/:userId"], async (_req, res) => {
    const row = (await db.query("SELECT snapshot FROM progress WHERE user_id = $1", [res.locals.user.id])).rows[0];
    if (!row) {
      res.status(404).json({ message: "Progress not found" });
      return;
    }
    res.json(row.snapshot);
  });

  router.put(["/", "/:userId"], async (req, res) => {
    const snapshot = req.body;
    if (!req.is("application/json") || req.get("Content-Length") === "0" || snapshot === null || typeof snapshot !== "object") {
      res.status(400).json({ message: "Snapshot must be a JSON object or array" });
      return;
    }
    await db.query(`
      INSERT INTO progress (user_id, snapshot, updated_at) VALUES ($1, $2, $3)
      ON CONFLICT(user_id) DO UPDATE SET snapshot = excluded.snapshot, updated_at = excluded.updated_at
    `, [res.locals.user.id, JSON.stringify(snapshot), Date.now()]);
    res.status(200).json({ message: "Progress saved" });
  });

  router.delete(["/", "/:userId"], async (_req, res) => {
    await db.query("DELETE FROM progress WHERE user_id = $1", [res.locals.user.id]);
    res.status(204).send();
  });

  return router;
}
