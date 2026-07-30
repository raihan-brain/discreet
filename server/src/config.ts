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

  // Public origin of the web client — used to build the links we email out
  // (verification + invite). Defaults to the Vite dev server.
  appUrl: (env.APP_URL ?? "http://localhost:5173").replace(/\/+$/, ""),

  // How long an emailed verification link stays valid.
  inviteVerifyTtlHours: parseIntEnv(env.INVITE_VERIFY_TTL_HOURS, 12),

  // First-run setup secret. Guards POST /auth/setup, the one-time route that
  // claims an instance with no accounts yet. Required in production (the
  // route fails closed without it); optional in dev, where an empty users
  // table is enough. Becomes inert the moment the first account exists.
  setupToken: env.SETUP_TOKEN || undefined,

  // How long an emailed password-reset link stays valid. Short-lived relative
  // to invite links — a reset link grants control of an existing account.
  passwordResetTtlMinutes: parseIntEnv(env.PASSWORD_RESET_TTL_MINUTES, 60),

  // Outbound email. With no SMTP_HOST we fall back to a logging transport that
  // prints the message (and any link) to the server log — enough for local dev
  // without a mail server. Set SMTP_* to send for real via nodemailer.
  email: {
    from: env.EMAIL_FROM ?? "Chat <no-reply@localhost>",
    smtp: env.SMTP_HOST
      ? {
          host: env.SMTP_HOST,
          port: parseIntEnv(env.SMTP_PORT, 587),
          // Implicit TLS on 465; STARTTLS (upgraded) on 587/25.
          secure: (env.SMTP_SECURE ?? (env.SMTP_PORT === "465" ? "true" : "false")) === "true",
          user: env.SMTP_USER,
          pass: env.SMTP_PASS,
        }
      : undefined,
  },
};

if (config.isProd && config.jwtSecret === DEV_SECRET) {
  throw new Error("JWT_SECRET must be set in production");
}
