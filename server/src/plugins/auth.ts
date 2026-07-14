import fp from "fastify-plugin";
import type { FastifyReply, FastifyRequest } from "fastify";
import { verifyAccessToken } from "../lib/tokens.js";
import { query } from "../db.js";
import { ApiError } from "../lib/errors.js";

declare module "fastify" {
  interface FastifyInstance {
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireAdmin: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
  interface FastifyRequest {
    userId: string;
  }
}

export default fp(async (app) => {
  app.decorateRequest("userId", "");

  app.decorate("authenticate", async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
    const userId = token ? await verifyAccessToken(token) : null;
    if (!userId) {
      await reply.code(401).send({ error: "unauthorized" });
      return;
    }
    req.userId = userId;
  });

  // Must run after authenticate in the preHandler chain.
  app.decorate("requireAdmin", async (req: FastifyRequest) => {
    const res = await query<{ is_admin: boolean }>(
      "select is_admin from users where id = $1",
      [req.userId],
    );
    if (!res.rows[0]?.is_admin) throw new ApiError(403, "admin only");
  });
});
