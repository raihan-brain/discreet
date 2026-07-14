import type { FastifyInstance } from "fastify";
import { query } from "../db.js";

export async function userRoutes(app: FastifyInstance): Promise<void> {
  // Everyone in this app was invited by the admin, so the member directory
  // is visible to all members (needed for the "new chat" picker).
  app.get("/users", { preHandler: [app.authenticate] }, async () => {
    const res = await query<{ id: string; display_name: string; email: string }>(
      "select id, display_name, email from users order by display_name",
    );
    return {
      users: res.rows.map((r) => ({
        id: r.id,
        displayName: r.display_name,
        email: r.email,
      })),
    };
  });
}
