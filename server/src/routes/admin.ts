import type { FastifyInstance } from "fastify";
import { query } from "../db.js";
import { createInviteSchema } from "../schemas.js";
import {
  createEmailInvite,
  generateInviteCode,
  listInvites,
  resendVerification,
} from "../services/invites.js";

// Re-exported for the bootstrap CLI (scripts/create-invite.ts).
export { generateInviteCode };

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  const adminOnly = { preHandler: [app.authenticate, app.requireAdmin] };

  app.post("/invites", adminOnly, async (req, reply) => {
    const body = createInviteSchema.parse(req.body ?? {});

    // Email invite: mint the code but withhold it — it's emailed only after the
    // recipient verifies the address. Returns a pending invite, never the code.
    // grantsAdmin is hardcoded false on both paths: admin belongs to the
    // first-run account (services/setup.ts), and the only other way to mint an
    // admin invite is the CLI, which needs DB access. See ADR-003.
    if (body.email) {
      const invite = await createEmailInvite({
        email: body.email,
        grantsAdmin: false,
        expiresInHours: body.expiresInHours ?? null,
        createdBy: req.userId,
      });
      reply.code(201);
      return { invite };
    }

    // Manual invite: code is returned for out-of-band sharing (legacy behaviour).
    const code = generateInviteCode();
    const res = await query<{ code: string; expires_at: Date | null }>(
      `insert into invites (code, created_by, grants_admin, expires_at)
       values ($1, $2, $3,
               case when $4::int is null then null
                    else now() + make_interval(hours => $4::int) end)
       returning code, expires_at`,
      [code, req.userId, false, body.expiresInHours ?? null],
    );
    reply.code(201);
    return {
      code: res.rows[0]!.code,
      expiresAt: res.rows[0]!.expires_at?.toISOString() ?? null,
    };
  });

  // Re-send the verification link for an invite still awaiting confirmation.
  app.post<{ Params: { code: string } }>(
    "/invites/:code/resend",
    adminOnly,
    async (req) => ({ invite: await resendVerification(req.params.code) }),
  );

  app.get("/invites", adminOnly, async () => ({ invites: await listInvites() }));
}
