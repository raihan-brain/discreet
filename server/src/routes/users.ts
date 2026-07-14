import type { FastifyInstance } from "fastify";
import { query } from "../db.js";

export async function userRoutes(app: FastifyInstance): Promise<void> {
  // Everyone in this app was invited by the admin, so the member directory
  // is visible to all members (needed for the "new chat" picker).
  app.get("/users", { preHandler: [app.authenticate] }, async () => {
    const res = await query<{
      id: string;
      display_name: string;
      email: string;
      public_key: Record<string, unknown> | null;
    }>(
      `select u.id, u.display_name, u.email, uk.public_key
       from users u left join user_keys uk on uk.user_id = u.id
       order by u.display_name`,
    );
    return {
      users: res.rows.map((r) => ({
        id: r.id,
        displayName: r.display_name,
        email: r.email,
        publicKey: r.public_key,
      })),
    };
  });
}
