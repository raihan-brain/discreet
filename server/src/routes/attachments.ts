import type { FastifyInstance } from "fastify";
import { config } from "../config.js";
import { ApiError } from "../lib/errors.js";
import { attachmentParamsSchema, uploadAttachmentQuerySchema } from "../schemas.js";
import { chatIdParamsSchema } from "../schemas.js";
import { createAttachment, getAttachmentForUser } from "../services/attachments.js";

export async function attachmentRoutes(app: FastifyInstance): Promise<void> {
  const auth = { preHandler: [app.authenticate] };

  // Raw binary upload. bodyLimit leaves headroom for the AES-GCM IV+tag that
  // encrypted uploads prepend/append to the plaintext image.
  app.post(
    "/chats/:id/attachments",
    { ...auth, bodyLimit: config.maxAttachmentBytes + 4096 },
    async (req, reply) => {
      const { id } = chatIdParamsSchema.parse(req.params);
      const { mime, encrypted } = uploadAttachmentQuerySchema.parse(req.query);
      const bytes = req.body;
      if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
        throw new ApiError(400, "empty upload");
      }
      const result = await createAttachment(req.userId, id, bytes, mime, encrypted);
      reply.code(201);
      return { id: result.id, byteSize: result.byteSize };
    },
  );

  app.get("/attachments/:id", auth, async (req, reply) => {
    const { id } = attachmentParamsSchema.parse(req.params);
    const found = await getAttachmentForUser(req.userId, id);
    if (!found) throw new ApiError(404, "attachment not found");
    return reply
      .header("content-type", found.mime)
      .header("content-disposition", "inline")
      .header("x-content-type-options", "nosniff")
      .header("cache-control", "private, max-age=86400")
      .send(found.bytes);
  });
}
