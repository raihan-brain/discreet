import { z } from "zod";

export const registerSchema = z.object({
  inviteCode: z.string().min(1),
  email: z.string().email().max(254),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(64),
});

// First-run setup: same account fields as registerSchema, but an invite code
// is replaced by the server-side SETUP_TOKEN (required in production only).
export const setupSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(64),
  setupToken: z.string().max(256).optional(),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(1),
});

export const forgotPasswordSchema = z.object({
  email: z.string().email().max(254),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(1).max(512),
  newPassword: z.string().min(8).max(128),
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
  .enum([
    "text/plain",
    "application/x-e2ee",
    // Attachment messages: content is a JSON descriptor (mime, dimensions,
    // caption). The -e2ee variant means that descriptor is itself encrypted.
    "application/x-attachment",
    "application/x-e2ee-attachment",
  ])
  .default("text/plain");

export const chatIdParamsSchema = z.object({ id: z.string().uuid() });

export const attachmentParamsSchema = z.object({ id: z.string().uuid() });

export const uploadAttachmentQuerySchema = z.object({
  mime: z.string().min(1).max(100),
  encrypted: z
    .enum(["0", "1", "true", "false"])
    .transform((v) => v === "1" || v === "true")
    .default("0"),
});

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
  attachmentId: z.string().uuid().optional(),
});

export const markReadSchema = z.object({
  lastReadMessageId: z.number().int().nonnegative(),
});

// --- spaces -----------------------------------------------------------------
export const spaceParamsSchema = z.object({ id: z.string().uuid() });
export const spaceMemberParamsSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
});
export const spaceChannelParamsSchema = z.object({
  id: z.string().uuid(),
  chatId: z.string().uuid(),
});

export const createSpaceSchema = z.object({
  name: z.string().trim().min(1).max(80),
});

export const renameSpaceSchema = createSpaceSchema;

export const createChannelSchema = z.object({
  name: z.string().trim().min(1).max(80),
});

export const addSpaceMemberSchema = z.object({
  userId: z.string().uuid(),
});

// --- friends & mutes ----------------------------------------------------
export const friendParamsSchema = z.object({ userId: z.string().uuid() });
export const addFriendSchema = z.object({ userId: z.string().uuid() });
export const muteParamsSchema = z.object({ userId: z.string().uuid() });
export const muteUserSchema = z.object({
  userId: z.string().uuid(),
  duration: z.enum(["1h", "1d", "forever"]),
});

export const setSpaceRoleSchema = z.object({
  role: z.enum(["admin", "member"]),
});

// No grantsAdmin: admin is the first-run account only (see services/setup.ts).
// zod strips unknown keys, so an older client still sending it is ignored
// rather than rejected. The invites.grants_admin column and its plumbing are
// untouched — re-enabling admin invites is adding this field back.
export const createInviteSchema = z.object({
  expiresInHours: z.number().int().positive().max(24 * 365).optional(),
  // When present, the code is withheld and emailed only after this address is
  // verified. Omit for a manual/copy-paste invite (legacy behaviour).
  email: z.string().email().max(254).optional(),
});

export const verifyInviteSchema = z.object({
  token: z.string().min(1).max(512),
});

// Client → server WebSocket events.
export const clientEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("message.send"),
    chatId: z.string().uuid(),
    clientMsgId: z.string().uuid(),
    content: z.string().min(1).max(20_000),
    contentType: contentTypeSchema,
    attachmentId: z.string().uuid().optional(),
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
