import type { FastifyInstance } from "fastify";
import { addFriendSchema, friendParamsSchema } from "../schemas.js";
import { addFriend, getFriends, removeFriend } from "../services/friends.js";

export async function friendRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: [app.authenticate] };

  app.get("/friends", auth, async (req) => {
    return { friends: await getFriends(req.userId) };
  });

  app.post("/friends", auth, async (req, reply) => {
    const body = addFriendSchema.parse(req.body);
    await addFriend(req.userId, body.userId);
    reply.code(201);
    return { ok: true };
  });

  app.delete("/friends/:userId", auth, async (req) => {
    const { userId } = friendParamsSchema.parse(req.params);
    await removeFriend(req.userId, userId);
    return { ok: true };
  });
}
