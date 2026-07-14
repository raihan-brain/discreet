// Mirrors the server's wire DTOs (server/src/types.ts and events.ts).

export interface UserDto {
  id: string;
  email: string;
  displayName: string;
  isAdmin: boolean;
}

export interface MemberDto {
  id: string;
  displayName: string;
}

export interface MessageDto {
  id: number;
  chatId: string;
  senderId: string;
  clientMsgId: string;
  content: string;
  contentType: string;
  createdAt: string;
  editedAt: string | null;
  /** Client-only: true while awaiting the server ack. */
  pending?: boolean;
}

export interface LastMessageDto {
  id: number;
  senderId: string;
  content: string;
  createdAt: string;
}

export interface WrappedChatKeyDto {
  epk: JsonWebKey;
  iv: string;
  ciphertext: string;
}

export interface ChatDto {
  id: string;
  isGroup: boolean;
  title: string | null;
  createdAt: string;
  isEncrypted: boolean;
  /** My wrapped copy of the chat key (null for plaintext chats). */
  encryptedKey: WrappedChatKeyDto | null;
  lastReadMessageId: number;
  unreadCount: number;
  lastMessage: LastMessageDto | null;
  members: MemberDto[];
  /** userId → last message id that member has read (read receipts). */
  memberReads: Record<string, number>;
}

export type ServerEvent =
  | { type: "ready"; onlineUserIds: string[] }
  | { type: "message.new"; message: MessageDto }
  | { type: "message.ack"; clientMsgId: string; message: MessageDto }
  | { type: "message.updated"; message: MessageDto }
  | {
      type: "message.deleted";
      chatId: string;
      messageId: number;
      lastMessage: LastMessageDto | null;
    }
  | { type: "chat.created"; chat: ChatDto }
  | { type: "typing"; chatId: string; userId: string }
  | { type: "read"; chatId: string; userId: string; lastReadMessageId: number }
  | { type: "presence"; userId: string; online: boolean }
  | { type: "pong" }
  | { type: "error"; message: string };

export type ClientEvent =
  | {
      type: "message.send";
      chatId: string;
      clientMsgId: string;
      content: string;
      contentType?: string;
    }
  | { type: "read"; chatId: string; lastReadMessageId: number }
  | { type: "typing"; chatId: string }
  | { type: "ping" };
