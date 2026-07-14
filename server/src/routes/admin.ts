import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { query } from "../db.js";
import { createInviteSchema } from "../schemas.js";

export function generateInviteCode(): string {
  return randomBytes(9).toString("base64url"); // 12 chars, 72 bits of entropy
}

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  const adminOnly = { preHandler: [app.authenticate, app.requireAdmin] };

  app.post("/invites", adminOnly, async (req, reply) => {
    const body = createInviteSchema.parse(req.body ?? {});
    const code = generateInviteCode();
    const res = await query<{ code: string; expires_at: Date | null }>(
      `insert into invites (code, created_by, grants_admin, expires_at)
       values ($1, $2, $3,
               case when $4::int is null then null
                    else now() + make_interval(hours => $4::int) end)
       returning code, expires_at`,
      [code, req.userId, body.grantsAdmin ?? false, body.expiresInHours ?? null],
    );
    reply.code(201);
    return {
      code: res.rows[0]!.code,
      expiresAt: res.rows[0]!.expires_at?.toISOString() ?? null,
    };
  });

  app.get("/invites", adminOnly, async () => {
    const res = await query<{
      code: string;
      grants_admin: boolean;
      created_at: Date;
      expires_at: Date | null;
      used_at: Date | null;
      used_by_name: string | null;
    }>(
      `select i.code, i.grants_admin, i.created_at, i.expires_at, i.used_at,
              u.display_name as used_by_name
       from invites i left join users u on u.id = i.used_by
       order by i.created_at desc`,
    );
    return {
      invites: res.rows.map((r) => ({
        code: r.code,
        grantsAdmin: r.grants_admin,
        createdAt: r.created_at.toISOString(),
        expiresAt: r.expires_at?.toISOString() ?? null,
        usedAt: r.used_at?.toISOString() ?? null,
        usedByName: r.used_by_name,
      })),
    };
  });
}
