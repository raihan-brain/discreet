import { z } from "zod";

export const registerSchema = z.object({
  inviteCode: z.string().min(1),
  email: z.string().email().max(254),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(64),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(1),
});

// E2EE blobs are opaque to the server — validated for shape, never inspected.
const wrappedChatKeySchema = z.object({
  epk: z.record(z.unknown()), // ephemeral ECDH public key (JWK)
  iv: z.string().min(1).max(64),
  ciphertext: z.string().min(1).max(4096),
});

export const encryptedKeysSchema = z
  .array(
    z.object({
      userId: z.string().uuid(),
      encryptedKey: wrappedChatKeySchema,
    }),
  )
  .min(2)
  .max(51);

export const createChatSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("dm"),
    userId: z.string().uuid(),
    encryptedKeys: encryptedKeysSchema.optional(),
  }),
  z.object({
    type: z.literal("group"),
    title: z.string().trim().min(1).max(80),
    memberIds: z.array(z.string().uuid()).min(1).max(50),
    encryptedKeys: encryptedKeysSchema.optional(),
  }),
]);

export const uploadKeysSchema = z.object({
  publicKey: z.record(z.unknown()), // ECDH public key (JWK)
  wrappedPrivateKey: z.object({
    salt: z.string().min(1).max(64),
    iv: z.string().min(1).max(64),
    ciphertext: z.string().min(1).max(8192),
    iterations: z.number().int().min(100_000).max(10_000_000),
  }),
});

export const contentTypeSchema = z
  .enum(["text/plain", "application/x-e2ee"])
  .default("text/plain");

export const chatIdParamsSchema = z.object({ id: z.string().uuid() });

export const messageParamsSchema = z.object({
  id: z.string().uuid(),
  messageId: z.coerce.number().int().positive(),
});

export const listMessagesQuerySchema = z.object({
  before: z.coerce.number().int().positive().optional(),
  since: z.coerce.number().int().nonnegative().optional(),
  around: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const editMessageSchema = z.object({
  content: z.string().min(1).max(20_000),
});

export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

// 20k max: ciphertext is base64 (~4/3 overhead) — clients cap plaintext at 8k.
export const sendMessageSchema = z.object({
  clientMsgId: z.string().uuid(),
  content: z.string().min(1).max(20_000),
  contentType: contentTypeSchema,
});

export const markReadSchema = z.object({
  lastReadMessageId: z.number().int().nonnegative(),
});

export const createInviteSchema = z.object({
  expiresInHours: z.number().int().positive().max(24 * 365).optional(),
  grantsAdmin: z.boolean().optional(),
});

// Client → server WebSocket events.
export const clientEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("message.send"),
    chatId: z.string().uuid(),
    clientMsgId: z.string().uuid(),
    content: z.string().min(1).max(20_000),
    contentType: contentTypeSchema,
  }),
  z.object({
    type: z.literal("read"),
    chatId: z.string().uuid(),
    lastReadMessageId: z.number().int().nonnegative(),
  }),
  z.object({ type: z.literal("typing"), chatId: z.string().uuid() }),
  z.object({ type: z.literal("ping") }),
]);

export type ClientEvent = z.infer<typeof clientEventSchema>;
