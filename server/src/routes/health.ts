import type { FastifyInstance } from "fastify";
import { query } from "../db.js";

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/healthz", async () => {
    await query("select 1");
    return { ok: true };
  });
}
