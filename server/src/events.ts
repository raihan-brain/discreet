import type { ChatDto, LastMessageDto, MessageDto } from "./types.js";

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
  | { type: "typing"; chatId: string; userId: string }
  | { type: "read"; chatId: string; userId: string; lastReadMessageId: number }
  | { type: "presence"; userId: string; online: boolean }
  | { type: "pong" }
  | { type: "error"; message: string };

// Envelope published across instances (Redis pub/sub or in-process bus).
// Recipients are resolved by the publishing instance so subscribers only need
// their local socket registry.
export interface BusEvent {
  recipients: string[] | "all";
  event: ServerEvent;
}
