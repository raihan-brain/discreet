import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import { ZodError } from "zod";
import { config } from "./config.js";
import { ApiError } from "./lib/errors.js";
import authPlugin from "./plugins/auth.js";
import { authRoutes } from "./routes/auth.js";
import { keyRoutes } from "./routes/keys.js";
import { userRoutes } from "./routes/users.js";
import { chatRoutes } from "./routes/chats.js";
import { spaceRoutes } from "./routes/spaces.js";
import { friendRoutes } from "./routes/friends.js";
import { muteRoutes } from "./routes/mutes.js";
import { attachmentRoutes } from "./routes/attachments.js";
import { adminRoutes } from "./routes/admin.js";
import { healthRoutes } from "./routes/health.js";
import { wsRoutes } from "./ws/handler.js";

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: config.isProd ? "info" : "debug" },
    trustProxy: true, // Cloud Run sits behind a proxy
  });

  // Browsers preflight PUT/PATCH/DELETE; without listing them here the actual
  // requests (edit, delete, E2EE key upload) are blocked client-side.
  await app.register(cors, {
    origin: config.corsOrigins,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  });
  await app.register(rateLimit, { global: false });
  await app.register(websocket);
  await app.register(authPlugin);

  // Raw binary parser for attachment uploads (the route sets its own bodyLimit).
  app.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer", bodyLimit: config.maxAttachmentBytes + 4096 },
    (_req, body, done) => done(null, body),
  );

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: "validation failed",
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }
    if (err instanceof ApiError) {
      return reply.code(err.status).send({ error: err.message });
    }
    // Fastify-generated client errors (rate limit 429, bad JSON 400, …)
    const { statusCode, message } = err as { statusCode?: number; message?: string };
    if (typeof statusCode === "number" && statusCode < 500) {
      return reply.code(statusCode).send({ error: message ?? "request failed" });
    }
    req.log.error(err);
    return reply.code(500).send({ error: "internal error" });
  });

  await app.register(healthRoutes);
  await app.register(authRoutes, { prefix: "/auth" });
  await app.register(keyRoutes);
  await app.register(userRoutes);
  await app.register(chatRoutes);
  await app.register(spaceRoutes);
  await app.register(friendRoutes);
  await app.register(muteRoutes);
  await app.register(attachmentRoutes);
  await app.register(adminRoutes, { prefix: "/admin" });
  await app.register(wsRoutes);

  return app;
}
