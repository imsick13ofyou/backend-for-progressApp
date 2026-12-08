import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// OWASP's scrypt option with 32 MiB memory per operation.
const prefix = "scrypt$32768$8$3";
export const dummyPasswordHash = `${prefix}$${"0".repeat(32)}$${"0".repeat(128)}`;
let activeHashes = 0;

async function derive(password: string, salt: string): Promise<Buffer> {
  // Bound memory use instead of queuing an unlimited number of expensive hashes.
  if (activeHashes >= 2) {
    throw Object.assign(new Error("Password service busy"), { status: 503 });
  }
  activeHashes++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, Buffer.from(salt, "hex"), 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (error, key) => {
        if (error) reject(error);
        else resolve(key);
      });
    });
  } finally {
    activeHashes--;
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const key = await derive(password, salt);
  return `${prefix}$${salt}$${key.toString("hex")}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const parts = encoded.split("$");
  if (parts.length !== 6 || parts.slice(0, 4).join("$") !== prefix || !/^[a-f0-9]{32}$/.test(parts[4]) || !/^[a-f0-9]{128}$/.test(parts[5])) {
    throw new Error("Unsupported password hash");
  }
  return timingSafeEqual(await derive(password, parts[4]), Buffer.from(parts[5], "hex"));
}
