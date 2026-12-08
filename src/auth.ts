import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Router, RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import type { Pool, PoolClient } from "pg";
import type { Config } from "./config";
import { dummyPasswordHash, hashPassword, verifyPassword } from "./passwords";
import { transaction } from "./db";

interface User { id: string; email: string }
interface StoredUser extends User { password_hash: string }

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function credentials(body: unknown): { email: string; password: string } | undefined {
  if (!body || typeof body !== "object") return;
  const { email, password } = body as Record<string, unknown>;
  if (typeof email !== "string" || typeof password !== "string") return;
  const normalizedEmail = email.trim().toLowerCase();
  if (normalizedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) return;
  if (password.length < 8 || password.length > 128) return;
  return { email: normalizedEmail, password };
}

export function createAuth(db: Pool, config: Config) {
  const router = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { message: "Too many authentication attempts; try again later" },
  });
  async function session(user: User, client: Pool | PoolClient = db) {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = Date.now() + config.sessionTtlHours * 60 * 60 * 1000;
    await client.query("DELETE FROM sessions WHERE expires_at <= $1", [Date.now()]);
    await client.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)", [hashToken(token), user.id, expiresAt]);
    return { user, token, expiresAt: new Date(expiresAt).toISOString() };
  }

  const requireAuth: RequestHandler = async (req, res, next) => {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.get("Authorization") ?? "");
    const tokenHash = match ? hashToken(match[1]) : undefined;
    const user = tokenHash ? (await db.query<User>(`
      SELECT users.id, users.email FROM sessions
      JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = $1 AND sessions.expires_at > $2
    `, [tokenHash, Date.now()])).rows[0] : undefined;
    if (!user) {
      res.setHeader("WWW-Authenticate", "Bearer");
      res.status(401).json({ message: "Unauthorized" });
      return;
    }
    res.locals.user = user;
    res.locals.sessionHash = tokenHash;
    next();
  };

  router.post("/register", limiter, async (req, res) => {
    const input = credentials(req.body);
    if (!input) {
      res.status(400).json({ message: "A valid email and a password of 8 to 128 characters are required" });
      return;
    }
    if ((await db.query("SELECT id FROM users WHERE email = $1", [input.email])).rowCount) {
      res.status(409).json({ message: "Email is already registered" });
      return;
    }
    const user = { id: randomUUID(), email: input.email };
    const passwordHash = await hashPassword(input.password);
    try {
      const result = await transaction(db, async (client) => {
        await client.query("INSERT INTO users (id, email, password_hash, created_at) VALUES ($1, $2, $3, $4)", [user.id, user.email, passwordHash, Date.now()]);
        return session(user, client);
      });
      res.status(201).json(result);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        res.status(409).json({ message: "Email is already registered" });
        return;
      }
      throw error;
    }
  });

  router.post("/login", limiter, async (req, res) => {
    const input = credentials(req.body);
    if (!input) {
      res.status(400).json({ message: "A valid email and a password of 8 to 128 characters are required" });
      return;
    }
    const user = (await db.query<StoredUser>("SELECT id, email, password_hash FROM users WHERE email = $1", [input.email])).rows[0];
    const valid = await verifyPassword(input.password, user?.password_hash ?? dummyPasswordHash);
    if (!user || !valid) {
      res.status(401).json({ message: "Invalid email or password" });
      return;
    }
    res.json(await session({ id: user.id, email: user.email }));
  });

  router.get("/me", requireAuth, (_req, res) => res.json({ user: res.locals.user }));
  router.post("/logout", requireAuth, async (_req, res) => {
    await db.query("DELETE FROM sessions WHERE token_hash = $1", [res.locals.sessionHash]);
    res.status(204).send();
  });

  return { router, requireAuth };
}
