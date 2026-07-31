import type { FastifyInstance } from "fastify";
import { muteParamsSchema, muteUserSchema } from "../schemas.js";
import { getMutes, muteUser, unmuteUser } from "../services/mutes.js";

export async function muteRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: [app.authenticate] };

  app.get("/mutes", auth, async (req) => {
    return { mutes: await getMutes(req.userId) };
  });

  app.post("/mutes", auth, async (req, reply) => {
    const body = muteUserSchema.parse(req.body);
    const mute = await muteUser(req.userId, body.userId, body.duration);
    reply.code(201);
    return { mute };
  });

  app.delete("/mutes/:userId", auth, async (req) => {
    const { userId } = muteParamsSchema.parse(req.params);
    await unmuteUser(req.userId, userId);
    return { ok: true };
  });
}
