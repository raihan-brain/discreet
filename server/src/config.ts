import path from "node:path";

const env = process.env;

const DEV_SECRET = "dev-secret-change-me";

export const config = {
  isProd: env.NODE_ENV === "production",
  host: env.HOST ?? "0.0.0.0",
  port: Number(env.PORT ?? 8080),
  databaseUrl: env.DATABASE_URL ?? "postgres://chat:chat@localhost:5432/chat",
  redisUrl: env.REDIS_URL || undefined,
  jwtSecret: env.JWT_SECRET ?? DEV_SECRET,
  accessTokenTtl: env.ACCESS_TOKEN_TTL ?? "15m",
  refreshTokenTtlDays: Number(env.REFRESH_TOKEN_TTL_DAYS ?? 30),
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
