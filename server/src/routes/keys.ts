import type { FastifyInstance } from "fastify";
import { query } from "../db.js";
import { ApiError } from "../lib/errors.js";
import { uploadKeysSchema } from "../schemas.js";

// E2EE key registry. The server stores the public key (public by design) and
// the private key ONLY in its client-side-encrypted (password-wrapped) form —
// it can never decrypt it. Registration is write-once: silently replacing a
// user's keys is exactly what a malicious server would do, so we refuse.
export async function keyRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: [app.authenticate] };

  app.put("/me/keys", auth, async (req, reply) => {
    const body = uploadKeysSchema.parse(req.body);
    try {
      await query(
        `insert into user_keys (user_id, public_key, wrapped_private_key)
         values ($1, $2, $3)`,
        [
          req.userId,
          JSON.stringify(body.publicKey),
          JSON.stringify(body.wrappedPrivateKey),
        ],
      );
    } catch (err) {
      if ((err as { code?: string }).code === "23505") {
        throw new ApiError(409, "keys already registered for this account");
      }
      throw err;
    }
    reply.code(201);
    return { ok: true };
  });

  app.get("/me/keys", auth, async (req) => {
    const res = await query<{
      public_key: Record<string, unknown>;
      wrapped_private_key: Record<string, unknown>;
    }>("select public_key, wrapped_private_key from user_keys where user_id = $1", [
      req.userId,
    ]);
    const row = res.rows[0];
    if (!row) throw new ApiError(404, "no keys registered");
    return { publicKey: row.public_key, wrappedPrivateKey: row.wrapped_private_key };
  });
}
