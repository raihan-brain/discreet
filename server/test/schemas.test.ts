import { describe, expect, it } from "vitest";
import {
  clientEventSchema,
  createChatSchema,
  createInviteSchema,
  listMessagesQuerySchema,
  registerSchema,
  searchQuerySchema,
  sendMessageSchema,
  uploadAttachmentQuerySchema,
  verifyInviteSchema,
} from "../src/schemas.js";

const UUID = "11111111-1111-1111-1111-111111111111";

describe("registerSchema", () => {
  it("accepts a well-formed registration and trims the display name", () => {
    const parsed = registerSchema.parse({
      inviteCode: "abc",
      email: "user@example.com",
      password: "supersecret",
      displayName: "  Ada  ",
    });
    expect(parsed.displayName).toBe("Ada");
  });

  it("rejects a short password", () => {
    const res = registerSchema.safeParse({
      inviteCode: "abc",
      email: "user@example.com",
      password: "short",
      displayName: "Ada",
    });
    expect(res.success).toBe(false);
  });

  it("rejects an invalid email", () => {
    const res = registerSchema.safeParse({
      inviteCode: "abc",
      email: "not-an-email",
      password: "supersecret",
      displayName: "Ada",
    });
    expect(res.success).toBe(false);
  });

  it("rejects a blank (whitespace-only) display name", () => {
    const res = registerSchema.safeParse({
      inviteCode: "abc",
      email: "user@example.com",
      password: "supersecret",
      displayName: "   ",
    });
    expect(res.success).toBe(false);
  });
});

describe("sendMessageSchema", () => {
  it("defaults contentType to text/plain", () => {
    const parsed = sendMessageSchema.parse({ clientMsgId: UUID, content: "hi" });
    expect(parsed.contentType).toBe("text/plain");
  });

  it("rejects empty content", () => {
    expect(sendMessageSchema.safeParse({ clientMsgId: UUID, content: "" }).success).toBe(false);
  });

  it("rejects a non-uuid clientMsgId", () => {
    expect(sendMessageSchema.safeParse({ clientMsgId: "nope", content: "hi" }).success).toBe(false);
  });
});

describe("listMessagesQuerySchema", () => {
  it("coerces string query params to numbers and applies the default limit", () => {
    const parsed = listMessagesQuerySchema.parse({ before: "42" });
    expect(parsed.before).toBe(42);
    expect(parsed.limit).toBe(50);
  });

  it("caps the limit at 200", () => {
    expect(listMessagesQuerySchema.safeParse({ limit: "500" }).success).toBe(false);
  });

  it("allows since=0 (nonnegative) but not before=0 (positive)", () => {
    expect(listMessagesQuerySchema.safeParse({ since: "0" }).success).toBe(true);
    expect(listMessagesQuerySchema.safeParse({ before: "0" }).success).toBe(false);
  });
});

describe("uploadAttachmentQuerySchema", () => {
  it("transforms the encrypted flag to a boolean and defaults to false", () => {
    expect(uploadAttachmentQuerySchema.parse({ mime: "image/png" }).encrypted).toBe(false);
    expect(uploadAttachmentQuerySchema.parse({ mime: "image/png", encrypted: "1" }).encrypted).toBe(true);
    expect(uploadAttachmentQuerySchema.parse({ mime: "image/png", encrypted: "true" }).encrypted).toBe(true);
  });
});

describe("searchQuerySchema", () => {
  it("trims the query and defaults the limit", () => {
    const parsed = searchQuerySchema.parse({ q: "  hello  " });
    expect(parsed.q).toBe("hello");
    expect(parsed.limit).toBe(20);
  });

  it("rejects an empty query", () => {
    expect(searchQuerySchema.safeParse({ q: "   " }).success).toBe(false);
  });
});

describe("createChatSchema", () => {
  it("accepts a dm with a target userId", () => {
    expect(createChatSchema.safeParse({ type: "dm", userId: UUID }).success).toBe(true);
  });

  it("accepts a group with a title and members", () => {
    expect(
      createChatSchema.safeParse({ type: "group", title: "Team", memberIds: [UUID] }).success,
    ).toBe(true);
  });

  it("rejects an unknown chat type", () => {
    expect(createChatSchema.safeParse({ type: "channel", userId: UUID }).success).toBe(false);
  });

  it("rejects a group with no members", () => {
    expect(createChatSchema.safeParse({ type: "group", title: "T", memberIds: [] }).success).toBe(false);
  });
});

describe("createInviteSchema", () => {
  it("accepts an empty body (manual invite)", () => {
    expect(createInviteSchema.safeParse({}).success).toBe(true);
  });

  it("accepts an email invite with options", () => {
    const res = createInviteSchema.safeParse({
      email: "invitee@example.com",
      grantsAdmin: true,
      expiresInHours: 48,
    });
    expect(res.success).toBe(true);
  });

  it("rejects a malformed invite email", () => {
    expect(createInviteSchema.safeParse({ email: "nope" }).success).toBe(false);
  });
});

describe("verifyInviteSchema", () => {
  it("requires a non-empty token", () => {
    expect(verifyInviteSchema.safeParse({ token: "abc" }).success).toBe(true);
    expect(verifyInviteSchema.safeParse({ token: "" }).success).toBe(false);
    expect(verifyInviteSchema.safeParse({}).success).toBe(false);
  });
});

describe("clientEventSchema", () => {
  it("parses a message.send event", () => {
    const res = clientEventSchema.safeParse({
      type: "message.send",
      chatId: UUID,
      clientMsgId: UUID,
      content: "hi",
    });
    expect(res.success).toBe(true);
  });

  it("parses a bare ping", () => {
    expect(clientEventSchema.safeParse({ type: "ping" }).success).toBe(true);
  });

  it("rejects an unknown event type", () => {
    expect(clientEventSchema.safeParse({ type: "subscribe", chatId: UUID }).success).toBe(false);
  });
});
