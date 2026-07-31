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
  attachmentId: string | null;
  /** Client-only: true while awaiting the server ack. */
  pending?: boolean;
  /** Client-only: object URL for the sender's own optimistic image preview. */
  localPreviewUrl?: string;
}

/** Decrypted (or plaintext) descriptor carried in an attachment message's content. */
export interface AttachmentDescriptor {
  mime: string;
  width: number;
  height: number;
  name?: string;
  caption?: string;
}

export interface LastMessageDto {
  id: number;
  senderId: string;
  content: string;
  contentType: string;
  createdAt: string;
}

export interface WrappedChatKeyDto {
  epk: JsonWebKey;
  iv: string;
  ciphertext: string;
}

export type SpaceRole = "owner" | "admin" | "member";

export interface SpaceMemberDto {
  id: string;
  displayName: string;
  role: SpaceRole;
}

export interface SpaceDto {
  id: string;
  name: string;
  ownerId: string;
  createdAt: string;
  myRole: SpaceRole;
  members: SpaceMemberDto[];
}

export interface ChatDto {
  id: string;
  isGroup: boolean;
  title: string | null;
  createdAt: string;
  /** Set when this chat is a channel inside a space. */
  spaceId: string | null;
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

export interface FriendDto extends MemberDto {
  isMuted: boolean;
  mutedUntil: string | null;
}

export interface MuteDto {
  userId: string;
  displayName: string;
  expiresAt: string | null;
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
  | { type: "chat.deleted"; chatId: string }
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

export type ClientEvent =
  | {
      type: "message.send";
      chatId: string;
      clientMsgId: string;
      content: string;
      contentType?: string;
      attachmentId?: string;
    }
  | { type: "read"; chatId: string; lastReadMessageId: number }
  | { type: "typing"; chatId: string }
  | { type: "ping" };
