import type { FastifyInstance } from "fastify";
import { loginSchema, refreshSchema, registerSchema } from "../schemas.js";
import {
  getUser,
  issueTokenPair,
  login,
  refreshTokenPair,
  registerWithInvite,
  revokeRefreshToken,
} from "../services/auth.js";

// Brute-force protection on everything that touches credentials.
const authLimited = {
  config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
};

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post("/register", authLimited, async (req, reply) => {
    const body = registerSchema.parse(req.body);
    const user = await registerWithInvite(body);
    reply.code(201);
    return { user, ...(await issueTokenPair(user.id)) };
  });

  app.post("/login", authLimited, async (req) => {
    const body = loginSchema.parse(req.body);
    const user = await login(body.email, body.password);
    return { user, ...(await issueTokenPair(user.id)) };
  });

  app.post("/refresh", authLimited, async (req) => {
    const body = refreshSchema.parse(req.body);
    return refreshTokenPair(body.refreshToken);
  });

  app.post("/logout", async (req) => {
    const body = refreshSchema.parse(req.body);
    await revokeRefreshToken(body.refreshToken);
    return { ok: true };
  });

  app.get("/me", { preHandler: [app.authenticate] }, async (req) => {
    return { user: await getUser(req.userId) };
  });
}
