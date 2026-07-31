import type pg from "pg";
import { query, withTransaction } from "../db.js";
import { ApiError } from "../lib/errors.js";
import { publish } from "../ws/pubsub.js";
import { hub } from "../ws/hub.js";
import { toChatDto, type ChatDto, type ChatRow } from "../types.js";

// One SELECT serves both the chat list and single-chat fetch: chat + caller's
// read state + unread count + last message + members, all in one round trip.
const CHAT_SELECT = `
select c.id, c.is_group, c.title, c.created_at, c.space_id, c.is_encrypted,
  cm.last_read_message_id,
  (select ck.encrypted_key from chat_keys ck
     where ck.chat_id = c.id and ck.user_id = cm.user_id) as encrypted_key,
  (select count(*)::int from messages m
     where m.chat_id = c.id
       and m.id > cm.last_read_message_id
       and m.sender_id <> cm.user_id) as unread_count,
  (select json_build_object(
       'id', m.id, 'senderId', m.sender_id, 'content', m.content,
       'contentType', m.content_type, 'createdAt', m.created_at)
     from messages m where m.chat_id = c.id
     order by m.id desc limit 1) as last_message,
  (select json_agg(json_build_object('id', u.id, 'displayName', u.display_name)
                   order by u.display_name)
     from chat_members cm2 join users u on u.id = cm2.user_id
     where cm2.chat_id = c.id) as members,
  (select json_object_agg(cm3.user_id, cm3.last_read_message_id)
     from chat_members cm3 where cm3.chat_id = c.id) as member_reads
from chats c
join chat_members cm on cm.chat_id = c.id and cm.user_id = $1`;

export async function getChatsForUser(userId: string): Promise<ChatDto[]> {
  const res = await query<ChatRow>(
    `${CHAT_SELECT}
     order by coalesce((select max(m.id) from messages m where m.chat_id = c.id), 0) desc,
              c.created_at desc`,
    [userId],
  );
  return res.rows.map(toChatDto);
}

export async function getChatForUser(
  chatId: string,
  userId: string,
): Promise<ChatDto | null> {
  const res = await query<ChatRow>(`${CHAT_SELECT} where c.id = $2`, [userId, chatId]);
  const row = res.rows[0];
  return row ? toChatDto(row) : null;
}

export async function memberIds(chatId: string): Promise<string[]> {
  const res = await query<{ user_id: string }>(
    "select user_id from chat_members where chat_id = $1",
    [chatId],
  );
  return res.rows.map((r) => r.user_id);
}

/** Everyone who shares at least one chat (DM, group, or space channel) with this user. */
export async function contactIds(userId: string): Promise<string[]> {
  const res = await query<{ user_id: string }>(
    `select distinct cm2.user_id
     from chat_members cm1
     join chat_members cm2 on cm2.chat_id = cm1.chat_id
     where cm1.user_id = $1 and cm2.user_id <> $1`,
    [userId],
  );
  return res.rows.map((r) => r.user_id);
}

export async function assertMember(chatId: string, userId: string): Promise<void> {
  const res = await query(
    "select 1 from chat_members where chat_id = $1 and user_id = $2",
    [chatId, userId],
  );
  if (!res.rowCount) throw new ApiError(403, "not a member of this chat");
}

async function assertUsersExist(ids: string[]): Promise<void> {
  const res = await query<{ n: number }>(
    "select count(*)::int as n from users where id = any($1::uuid[])",
    [ids],
  );
  if (res.rows[0]!.n !== ids.length) throw new ApiError(404, "unknown user");
}

/** Per-recipient DTO so unread counts/read state are from their perspective. */
export async function publishChatCreated(chatId: string, recipientIds: string[]) {
  for (const recipientId of recipientIds) {
    const chat = await getChatForUser(chatId, recipientId);
    if (chat) publish({ recipients: [recipientId], event: { type: "chat.created", chat } });
  }
}

export interface EncryptedKeyEntry {
  userId: string;
  encryptedKey: Record<string, unknown>;
}

/** Every member must get a wrapped copy of the chat key, nobody else. */
function assertKeysCoverMembers(entries: EncryptedKeyEntry[], memberIds: string[]): void {
  const provided = new Set(entries.map((e) => e.userId));
  const members = new Set(memberIds);
  const covered =
    provided.size === members.size && [...members].every((id) => provided.has(id));
  if (!covered) {
    throw new ApiError(400, "encryptedKeys must cover exactly the chat members");
  }
}

async function insertChatKeys(
  client: pg.PoolClient,
  chatId: string,
  entries: EncryptedKeyEntry[],
): Promise<void> {
  for (const entry of entries) {
    await client.query(
      "insert into chat_keys (chat_id, user_id, encrypted_key) values ($1, $2, $3)",
      [chatId, entry.userId, JSON.stringify(entry.encryptedKey)],
    );
  }
}

export async function createDm(
  userId: string,
  otherUserId: string,
  encryptedKeys?: EncryptedKeyEntry[],
): Promise<{ chat: ChatDto; created: boolean }> {
  if (userId === otherUserId) throw new ApiError(400, "cannot DM yourself");
  await assertUsersExist([otherUserId]);
  if (encryptedKeys) assertKeysCoverMembers(encryptedKeys, [userId, otherUserId]);

  const dmKey = [userId, otherUserId].sort().join(":");
  const { chatId, created } = await withTransaction(async (client) => {
    const ins = await client.query<{ id: string }>(
      `insert into chats (is_group, dm_key, created_by, is_encrypted)
       values (false, $1, $2, $3)
       on conflict (dm_key) do nothing returning id`,
      [dmKey, userId, encryptedKeys !== undefined],
    );
    if (ins.rows[0]) {
      await client.query(
        "insert into chat_members (chat_id, user_id) values ($1, $2), ($1, $3)",
        [ins.rows[0].id, userId, otherUserId],
      );
      if (encryptedKeys) await insertChatKeys(client, ins.rows[0].id, encryptedKeys);
      return { chatId: ins.rows[0].id, created: true };
    }
    // Existing DM wins — its encryption state is already settled.
    const existing = await client.query<{ id: string }>(
      "select id from chats where dm_key = $1",
      [dmKey],
    );
    return { chatId: existing.rows[0]!.id, created: false };
  });

  if (created) {
    await publishChatCreated(chatId, [otherUserId]);
    // Brand-new contacts — neither side gets a presence update from the
    // other's next connect/disconnect toggle without this, since that toggle
    // is scoped to contacts as of *its own* time, not retroactively.
    if (hub.isOnline(otherUserId)) {
      publish({ recipients: [userId], event: { type: "presence", userId: otherUserId, online: true } });
    }
    if (hub.isOnline(userId)) {
      publish({ recipients: [otherUserId], event: { type: "presence", userId, online: true } });
    }
  }
  const chat = await getChatForUser(chatId, userId);
  return { chat: chat!, created };
}

export async function createGroup(
  userId: string,
  title: string,
  members: string[],
  encryptedKeys?: EncryptedKeyEntry[],
): Promise<{ chat: ChatDto; created: boolean }> {
  const ids = [...new Set([userId, ...members])];
  await assertUsersExist(ids);
  if (encryptedKeys) assertKeysCoverMembers(encryptedKeys, ids);

  const chatId = await withTransaction(async (client) => {
    const res = await client.query<{ id: string }>(
      `insert into chats (is_group, title, created_by, is_encrypted)
       values (true, $1, $2, $3) returning id`,
      [title, userId, encryptedKeys !== undefined],
    );
    const id = res.rows[0]!.id;
    for (const memberId of ids) {
      await client.query(
        "insert into chat_members (chat_id, user_id) values ($1, $2)",
        [id, memberId],
      );
    }
    if (encryptedKeys) await insertChatKeys(client, id, encryptedKeys);
    return id;
  });

  await publishChatCreated(chatId, ids.filter((id) => id !== userId));
  const chat = await getChatForUser(chatId, userId);
  return { chat: chat!, created: true };
}
