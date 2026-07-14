import { query } from "../db.js";
import { ApiError } from "../lib/errors.js";
import { publish } from "../ws/pubsub.js";
import { claimAttachment, deleteAttachment } from "./attachments.js";
import { assertMember, memberIds } from "./chats.js";
import {
  toMessageDto,
  type LastMessageDto,
  type MessageDto,
  type MessageRow,
} from "../types.js";

export async function sendMessage(
  senderId: string,
  chatId: string,
  clientMsgId: string,
  content: string,
  contentType = "text/plain",
  attachmentId?: string,
): Promise<{ message: MessageDto; duplicate: boolean }> {
  await assertMember(chatId, senderId);
  if (attachmentId) await claimAttachment(senderId, chatId, attachmentId);

  const inserted = await query<MessageRow>(
    `insert into messages (chat_id, sender_id, client_msg_id, content, content_type, attachment_id)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (chat_id, sender_id, client_msg_id) do nothing
     returning *`,
    [chatId, senderId, clientMsgId, content, contentType, attachmentId ?? null],
  );

  let row = inserted.rows[0];
  const duplicate = !row;
  if (!row) {
    // Retry of a send that already landed — return the canonical message.
    const existing = await query<MessageRow>(
      "select * from messages where chat_id = $1 and sender_id = $2 and client_msg_id = $3",
      [chatId, senderId, clientMsgId],
    );
    row = existing.rows[0]!;
  }
  const message = toMessageDto(row);

  if (!duplicate) {
    // The sender has trivially read their own message.
    await query(
      `update chat_members set last_read_message_id = greatest(last_read_message_id, $1)
       where chat_id = $2 and user_id = $3`,
      [message.id, chatId, senderId],
    );
    publish({
      recipients: await memberIds(chatId),
      event: { type: "message.new", message },
    });
  }
  return { message, duplicate };
}

export async function listMessages(
  userId: string,
  chatId: string,
  opts: { before?: number; since?: number; around?: number; limit: number },
): Promise<MessageDto[]> {
  await assertMember(chatId, userId);

  // around=: a window centered on one message (jump-to-search-result).
  if (opts.around !== undefined) {
    const half = Math.ceil(opts.limit / 2);
    const [before, after] = await Promise.all([
      query<MessageRow>(
        "select * from messages where chat_id = $1 and id <= $2 order by id desc limit $3",
        [chatId, opts.around, half],
      ),
      query<MessageRow>(
        "select * from messages where chat_id = $1 and id > $2 order by id asc limit $3",
        [chatId, opts.around, half],
      ),
    ]);
    return [...before.rows.map(toMessageDto).reverse(), ...after.rows.map(toMessageDto)];
  }

  if (opts.since !== undefined) {
    const res = await query<MessageRow>(
      `select * from messages where chat_id = $1 and id > $2 order by id asc limit $3`,
      [chatId, opts.since, opts.limit],
    );
    return res.rows.map(toMessageDto);
  }

  const params: unknown[] = [chatId];
  let where = "chat_id = $1";
  if (opts.before !== undefined) {
    params.push(opts.before);
    where += ` and id < $${params.length}`;
  }
  params.push(opts.limit);
  const res = await query<MessageRow>(
    `select * from messages where ${where} order by id desc limit $${params.length}`,
    params,
  );
  return res.rows.map(toMessageDto).reverse();
}

export async function markRead(
  userId: string,
  chatId: string,
  lastReadMessageId: number,
): Promise<void> {
  // Scoped to the caller's membership row; monotonic — and only broadcast a
  // read receipt when the position actually advanced.
  const res = await query(
    `update chat_members set last_read_message_id = $1
     where chat_id = $2 and user_id = $3 and last_read_message_id < $1`,
    [lastReadMessageId, chatId, userId],
  );
  if (res.rowCount) {
    publish({
      recipients: await memberIds(chatId),
      event: { type: "read", chatId, userId, lastReadMessageId },
    });
  }
}

/** Author-only edit. */
export async function editMessage(
  userId: string,
  chatId: string,
  messageId: number,
  content: string,
): Promise<MessageDto> {
  const res = await query<MessageRow>(
    `update messages set content = $1, edited_at = now()
     where id = $2 and chat_id = $3 and sender_id = $4
     returning *`,
    [content, messageId, chatId, userId],
  );
  const row = res.rows[0];
  if (!row) throw new ApiError(404, "message not found or not editable");
  const message = toMessageDto(row);
  publish({
    recipients: await memberIds(chatId),
    event: { type: "message.updated", message },
  });
  return message;
}

/**
 * Author-only HARD delete — the row is removed from the database entirely
 * (privacy: no tombstone, no retained content or metadata). Returns the
 * chat's new latest message so previews can update.
 */
export async function deleteMessage(
  userId: string,
  chatId: string,
  messageId: number,
): Promise<{ lastMessage: LastMessageDto | null }> {
  const res = await query<{ attachment_id: string | null }>(
    `delete from messages where id = $1 and chat_id = $2 and sender_id = $3
     returning attachment_id`,
    [messageId, chatId, userId],
  );
  if (!res.rowCount) throw new ApiError(404, "message not found");
  // Purge the blob too — hard delete means the image is gone, not just unlinked.
  const attachmentId = res.rows[0]?.attachment_id;
  if (attachmentId) await deleteAttachment(attachmentId);

  const last = await query<MessageRow>(
    "select * from messages where chat_id = $1 order by id desc limit 1",
    [chatId],
  );
  const row = last.rows[0];
  const lastMessage: LastMessageDto | null = row
    ? {
        id: Number(row.id),
        senderId: row.sender_id,
        content: row.content,
        contentType: row.content_type,
        createdAt: row.created_at.toISOString(),
      }
    : null;

  publish({
    recipients: await memberIds(chatId),
    event: { type: "message.deleted", chatId, messageId, lastMessage },
  });
  return { lastMessage };
}

/** Full-text search across every chat the caller belongs to. */
export async function searchMessages(
  userId: string,
  q: string,
  limit: number,
): Promise<MessageDto[]> {
  const res = await query<MessageRow>(
    `select m.* from messages m
     join chat_members cm on cm.chat_id = m.chat_id and cm.user_id = $1
     where m.content_type = 'text/plain'
       and to_tsvector('simple', m.content) @@ plainto_tsquery('simple', $2)
     order by m.id desc limit $3`,
    [userId, q, limit],
  );
  return res.rows.map(toMessageDto);
}
