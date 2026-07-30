import type { FastifyInstance } from "fastify";
import {
  forgotPasswordSchema,
  loginSchema,
  refreshSchema,
  registerSchema,
  resetPasswordSchema,
  setupSchema,
  verifyInviteSchema,
} from "../schemas.js";
import {
  getUser,
  issueTokenPair,
  login,
  refreshTokenPair,
  registerWithInvite,
  requestPasswordReset,
  resetPassword,
  revokeRefreshToken,
} from "../services/auth.js";
import { verifyInviteEmail } from "../services/invites.js";
import { createFirstAdmin, getSetupStatus } from "../services/setup.js";

// Brute-force protection on everything that touches credentials.
const authLimited = {
  config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
};

// Tighter still: /setup is the one endpoint where guessing a server-side
// secret would win something.
const setupLimited = {
  config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
};

export async function authRoutes(app: FastifyInstance): Promise<void> {
  // First-run setup. Public by necessity — there is no account to authenticate
  // as yet — and inert the moment one exists. See services/setup.ts.
  app.get("/setup-status", authLimited, async () => getSetupStatus());

  app.post("/setup", setupLimited, async (req, reply) => {
    const body = setupSchema.parse(req.body);
    const user = await createFirstAdmin(body);
    reply.code(201);
    return { user, ...(await issueTokenPair(user.id)) };
  });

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

  // Always 200s regardless of whether the address has an account — the
  // response must not be a way to enumerate registered emails.
  app.post("/forgot-password", authLimited, async (req) => {
    const body = forgotPasswordSchema.parse(req.body);
    await requestPasswordReset(body.email);
    return { ok: true };
  });

  app.post("/reset-password", authLimited, async (req) => {
    const body = resetPasswordSchema.parse(req.body);
    await resetPassword(body.token, body.newPassword);
    return { ok: true };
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
