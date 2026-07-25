import path from "node:path";

const env = process.env;

const DEV_SECRET = "dev-secret-change-me";

// 8787 by default: 8080 is commonly taken on Windows (NVIDIA Broadcast, etc.).
// Cloud Run injects PORT itself in production.
const DEFAULT_PORT = 8787;

/**
 * Parse a positive integer from an environment string, falling back when the
 * value is missing or malformed. Without this, `Number("")` is 0 and
 * `Number("8787abc")` is NaN — either would silently break `listen()`.
 */
export function parseIntEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export const config = {
  isProd: env.NODE_ENV === "production",
  host: env.HOST ?? "0.0.0.0",
  port: parseIntEnv(env.PORT, DEFAULT_PORT),
  databaseUrl: env.DATABASE_URL ?? "postgres://chat:chat@localhost:5432/chat",
  redisUrl: env.REDIS_URL || undefined,
  jwtSecret: env.JWT_SECRET ?? DEV_SECRET,
  accessTokenTtl: env.ACCESS_TOKEN_TTL ?? "15m",
  refreshTokenTtlDays: parseIntEnv(env.REFRESH_TOKEN_TTL_DAYS, 30),
  corsOrigins: env.CORS_ORIGIN
    ? env.CORS_ORIGIN.split(",").map((o) => o.trim())
    : true, // dev default: reflect any origin
  // Attachment blob storage. Local disk by default; on ephemeral hosts (Cloud
  // Run) point STORAGE_DIR at a mounted volume or swap in an S3/GCS BlobStore.
  storageDir: env.STORAGE_DIR ?? path.resolve(process.cwd(), "data/attachments"),
  maxAttachmentBytes: Number(env.MAX_ATTACHMENT_BYTES ?? 5 * 1024 * 1024),
};

if (config.isProd && config.jwtSecret === DEV_SECRET) {
  throw new Error("JWT_SECRET must be set in production");
}
