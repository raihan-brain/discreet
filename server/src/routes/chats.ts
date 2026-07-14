import type { FastifyInstance } from "fastify";
import {
  chatIdParamsSchema,
  createChatSchema,
  editMessageSchema,
  listMessagesQuerySchema,
  markReadSchema,
  messageParamsSchema,
  searchQuerySchema,
  sendMessageSchema,
} from "../schemas.js";
import { createDm, createGroup, getChatsForUser } from "../services/chats.js";
import {
  deleteMessage,
  editMessage,
  listMessages,
  markRead,
  searchMessages,
  sendMessage,
} from "../services/messages.js";

export async function chatRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: [app.authenticate] };

  app.get("/chats", auth, async (req) => {
    return { chats: await getChatsForUser(req.userId) };
  });

  app.post("/chats", auth, async (req, reply) => {
    const body = createChatSchema.parse(req.body);
    const result =
      body.type === "dm"
        ? await createDm(req.userId, body.userId, body.encryptedKeys)
        : await createGroup(req.userId, body.title, body.memberIds, body.encryptedKeys);
    reply.code(result.created ? 201 : 200);
    return { chat: result.chat };
  });

  app.get("/chats/:id/messages", auth, async (req) => {
    const { id } = chatIdParamsSchema.parse(req.params);
    const q = listMessagesQuerySchema.parse(req.query);
    return { messages: await listMessages(req.userId, id, q) };
  });

  // REST fallback for sending; the primary path is the WebSocket.
  app.post("/chats/:id/messages", auth, async (req, reply) => {
    const { id } = chatIdParamsSchema.parse(req.params);
    const body = sendMessageSchema.parse(req.body);
    const { message, duplicate } = await sendMessage(
      req.userId,
      id,
      body.clientMsgId,
      body.content,
      body.contentType,
      body.attachmentId,
    );
    reply.code(duplicate ? 200 : 201);
    return { message };
  });

  app.post("/chats/:id/read", auth, async (req) => {
    const { id } = chatIdParamsSchema.parse(req.params);
    const body = markReadSchema.parse(req.body);
    await markRead(req.userId, id, body.lastReadMessageId);
    return { ok: true };
  });

  app.patch("/chats/:id/messages/:messageId", auth, async (req) => {
    const { id, messageId } = messageParamsSchema.parse(req.params);
    const body = editMessageSchema.parse(req.body);
    return { message: await editMessage(req.userId, id, messageId, body.content) };
  });

  app.delete("/chats/:id/messages/:messageId", auth, async (req) => {
    const { id, messageId } = messageParamsSchema.parse(req.params);
    const { lastMessage } = await deleteMessage(req.userId, id, messageId);
    return { ok: true, messageId, lastMessage };
  });

  app.get("/search", auth, async (req) => {
    const { q, limit } = searchQuerySchema.parse(req.query);
    return { messages: await searchMessages(req.userId, q, limit) };
  });
}
