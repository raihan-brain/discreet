// Wire DTOs (camelCase) and mappers from Postgres rows (snake_case).
// messages.id is a Postgres bigint → node-pg returns it as a string; we map to
// number (safe: chat volume will never approach 2^53).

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
}

export interface LastMessageDto {
  id: number;
  senderId: string;
  content: string;
  contentType: string;
  createdAt: string;
}

/** Opaque E2EE blob: ephemeral public key + AES-GCM ciphertext (client-defined). */
export type WrappedChatKey = Record<string, unknown>;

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
  /** The requesting user's role in this space. */
  myRole: SpaceRole;
  members: SpaceMemberDto[];
}

export interface SpaceRow {
  id: string;
  name: string;
  owner_id: string;
  created_at: Date;
  my_role: SpaceRole;
  members: SpaceMemberDto[] | null;
}

export function toSpaceDto(row: SpaceRow): SpaceDto {
  return {
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    createdAt: row.created_at.toISOString(),
    myRole: row.my_role,
    members: row.members ?? [],
  };
}

export interface ChatDto {
  id: string;
  isGroup: boolean;
  title: string | null;
  createdAt: string;
  /** Set when this chat is a channel inside a space. */
  spaceId: string | null;
  isEncrypted: boolean;
  /** The caller's own wrapped copy of the chat key (null for plaintext chats). */
  encryptedKey: WrappedChatKey | null;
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

export interface FriendRow {
  id: string;
  display_name: string;
  is_muted: boolean;
  muted_until: Date | null;
}

export function toFriendDto(row: FriendRow): FriendDto {
  return {
    id: row.id,
    displayName: row.display_name,
    isMuted: row.is_muted,
    mutedUntil: row.muted_until?.toISOString() ?? null,
  };
}

export interface MuteDto {
  userId: string;
  displayName: string;
  expiresAt: string | null;
}

export interface MuteRow {
  user_id: string;
  display_name: string;
  expires_at: Date | null;
}

export function toMuteDto(row: MuteRow): MuteDto {
  return {
    userId: row.user_id,
    displayName: row.display_name,
    expiresAt: row.expires_at?.toISOString() ?? null,
  };
}

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  display_name: string;
  is_admin: boolean;
  created_at: Date;
}

export function toUserDto(row: UserRow): UserDto {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    isAdmin: row.is_admin,
  };
}

export interface MessageRow {
  id: string;
  chat_id: string;
  sender_id: string;
  client_msg_id: string;
  content: string;
  content_type: string;
  created_at: Date;
  edited_at: Date | null;
  attachment_id: string | null;
}

export function toMessageDto(row: MessageRow): MessageDto {
  return {
    id: Number(row.id),
    chatId: row.chat_id,
    senderId: row.sender_id,
    clientMsgId: row.client_msg_id,
    content: row.content,
    contentType: row.content_type,
    createdAt: row.created_at.toISOString(),
    editedAt: row.edited_at?.toISOString() ?? null,
    attachmentId: row.attachment_id ?? null,
  };
}

export interface ChatRow {
  id: string;
  is_group: boolean;
  title: string | null;
  created_at: Date;
  space_id: string | null;
  is_encrypted: boolean;
  encrypted_key: WrappedChatKey | null;
  last_read_message_id: string;
  unread_count: number;
  last_message: LastMessageDto | null;
  members: MemberDto[];
  member_reads: Record<string, number> | null;
}

export function toChatDto(row: ChatRow): ChatDto {
  return {
    id: row.id,
    isGroup: row.is_group,
    title: row.title,
    createdAt: row.created_at.toISOString(),
    spaceId: row.space_id ?? null,
    isEncrypted: row.is_encrypted,
    encryptedKey: row.encrypted_key ?? null,
    lastReadMessageId: Number(row.last_read_message_id),
    unreadCount: row.unread_count,
    lastMessage: row.last_message,
    members: row.members ?? [],
    memberReads: row.member_reads ?? {},
  };
}
