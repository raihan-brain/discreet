import type { ChatDto, LastMessageDto, MessageDto, SpaceDto } from "./types.js";

// Server → client WebSocket events.
export type ServerEvent =
  | { type: "ready"; onlineUserIds: string[] }
  | { type: "message.new"; message: MessageDto }
  | { type: "message.ack"; clientMsgId: string; message: MessageDto }
  | { type: "message.updated"; message: MessageDto }
  | {
      type: "message.deleted";
      chatId: string;
      messageId: number;
      /** The chat's new latest message, for sidebar previews. */
      lastMessage: LastMessageDto | null;
    }
  | { type: "chat.created"; chat: ChatDto }
  | { type: "chat.deleted"; chatId: string }
  // Space membership/structure changed; clients resync (family-scale = cheap).
  // The DTO is per-recipient where it matters (myRole), so space.* events carry
  // ids and clients refetch rather than trusting a broadcast DTO.
  | { type: "space.updated"; spaceId: string }
  | { type: "space.removed"; spaceId: string }
  | { type: "typing"; chatId: string; userId: string }
  | { type: "read"; chatId: string; userId: string; lastReadMessageId: number }
  | { type: "presence"; userId: string; online: boolean }
  | { type: "friend.added"; userId: string }
  | { type: "friend.removed"; userId: string }
  | { type: "mute.updated"; userId: string; expiresAt: string | null }
  | { type: "mute.removed"; userId: string }
  | { type: "pong" }
  | { type: "error"; message: string };

// Envelope published across instances (Redis pub/sub or in-process bus).
// Recipients are resolved by the publishing instance so subscribers only need
// their local socket registry.
export interface BusEvent {
  recipients: string[] | "all";
  event: ServerEvent;
}
