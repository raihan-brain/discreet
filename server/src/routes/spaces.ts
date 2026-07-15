import type { FastifyInstance } from "fastify";
import {
  addSpaceMemberSchema,
  createChannelSchema,
  createSpaceSchema,
  renameSpaceSchema,
  setSpaceRoleSchema,
  spaceChannelParamsSchema,
  spaceMemberParamsSchema,
  spaceParamsSchema,
} from "../schemas.js";
import { getChatForUser } from "../services/chats.js";
import {
  addMember,
  createChannel,
  createSpace,
  deleteChannel,
  deleteSpace,
  getSpacesForUser,
  removeMember,
  renameSpace,
  setRole,
} from "../services/spaces.js";

export async function spaceRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: [app.authenticate] };

  app.get("/spaces", auth, async (req) => {
    return { spaces: await getSpacesForUser(req.userId) };
  });

  app.post("/spaces", auth, async (req, reply) => {
    const body = createSpaceSchema.parse(req.body);
    const { space, generalChatId } = await createSpace(req.userId, body.name);
    reply.code(201);
    return { space, chat: await getChatForUser(generalChatId, req.userId) };
  });

  app.patch("/spaces/:id", auth, async (req) => {
    const { id } = spaceParamsSchema.parse(req.params);
    const body = renameSpaceSchema.parse(req.body);
    return { space: await renameSpace(req.userId, id, body.name) };
  });

  app.delete("/spaces/:id", auth, async (req) => {
    const { id } = spaceParamsSchema.parse(req.params);
    await deleteSpace(req.userId, id);
    return { ok: true };
  });

  app.post("/spaces/:id/channels", auth, async (req, reply) => {
    const { id } = spaceParamsSchema.parse(req.params);
    const body = createChannelSchema.parse(req.body);
    const chatId = await createChannel(req.userId, id, body.name);
    reply.code(201);
    return { chat: await getChatForUser(chatId, req.userId) };
  });

  app.delete("/spaces/:id/channels/:chatId", auth, async (req) => {
    const { id, chatId } = spaceChannelParamsSchema.parse(req.params);
    await deleteChannel(req.userId, id, chatId);
    return { ok: true };
  });

  app.post("/spaces/:id/members", auth, async (req, reply) => {
    const { id } = spaceParamsSchema.parse(req.params);
    const body = addSpaceMemberSchema.parse(req.body);
    await addMember(req.userId, id, body.userId);
    reply.code(201);
    return { ok: true };
  });

  app.delete("/spaces/:id/members/:userId", auth, async (req) => {
    const { id, userId } = spaceMemberParamsSchema.parse(req.params);
    await removeMember(req.userId, id, userId);
    return { ok: true };
  });

  app.patch("/spaces/:id/members/:userId", auth, async (req) => {
    const { id, userId } = spaceMemberParamsSchema.parse(req.params);
    const body = setSpaceRoleSchema.parse(req.body);
    await setRole(req.userId, id, userId, body.role);
    return { ok: true };
  });
}
