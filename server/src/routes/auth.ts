import type { FastifyInstance } from "fastify";
import {
  loginSchema,
  refreshSchema,
  registerSchema,
  verifyInviteSchema,
} from "../schemas.js";
import {
  getUser,
  issueTokenPair,
  login,
  refreshTokenPair,
  registerWithInvite,
  revokeRefreshToken,
} from "../services/auth.js";
import { verifyInviteEmail } from "../services/invites.js";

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

  // Recipient clicks the emailed verification link. Confirms the address and
  // triggers delivery of the invite code; returns it so this browser can go
  // straight to registration.
  app.post("/verify-invite", authLimited, async (req) => {
    const body = verifyInviteSchema.parse(req.body);
    return verifyInviteEmail(body.token);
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
