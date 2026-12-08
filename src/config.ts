export interface Config {
  port: number;
  host: string;
  databaseUrl: string;
  corsOrigins: string[];
  sessionTtlHours: number;
  trustProxy: string[] | number | false;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === "production";
  const rawPort = env.PORT ?? "3001";
  if (!/^\d+$/.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }

  if (production && !env.DATABASE_URL) {
    throw new Error("Production requires DATABASE_URL for PostgreSQL");
  }
  const databaseUrl = env.DATABASE_URL || "postgresql://progress:progress@localhost:5432/progress";
  try {
    const url = new URL(databaseUrl);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || url.pathname.length < 2) throw new Error();
  } catch {
    throw new Error("DATABASE_URL must be a PostgreSQL connection URL with a database name");
  }

  const sessionTtlHours = Number(env.SESSION_TTL_HOURS ?? "168");
  if (!Number.isInteger(sessionTtlHours) || sessionTtlHours < 1 || sessionTtlHours > 720) {
    throw new Error("SESSION_TTL_HOURS must be an integer between 1 and 720");
  }

  const corsOrigins = (env.CORS_ORIGINS ?? (production ? "" : "http://localhost:5173,http://localhost:3000"))
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  for (const origin of corsOrigins) {
    const url = new URL(origin);
    if (!["http:", "https:"].includes(url.protocol) || url.origin !== origin) {
      throw new Error("CORS_ORIGINS must contain exact http(s) origins without paths or trailing slashes");
    }
  }

  return {
    port: Number(rawPort),
    host: env.HOST || "0.0.0.0",
    databaseUrl,
    corsOrigins,
    sessionTtlHours,
    trustProxy: env.TRUST_PROXY === "1" ? 1 : env.TRUST_PROXY ? env.TRUST_PROXY.split(",").map((proxy) => proxy.trim()).filter(Boolean) : false,
  };
}
