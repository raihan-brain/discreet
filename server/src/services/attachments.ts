import { query } from "../db.js";
import { ApiError } from "../lib/errors.js";
import { blobStore } from "../lib/blobStore.js";
import { assertMember } from "./chats.js";

// Image mimes accepted for PLAINTEXT chats (the server can see the bytes).
// Encrypted uploads arrive as application/octet-stream — opaque ciphertext —
// so the real type lives in the encrypted message descriptor instead.
const ALLOWED_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

export interface AttachmentRow {
  id: string;
  chat_id: string;
  uploader_id: string;
  mime: string;
  byte_size: number;
  encrypted: boolean;
  storage_key: string;
}

export async function createAttachment(
  userId: string,
  chatId: string,
  bytes: Buffer,
  declaredMime: string,
  encrypted: boolean,
): Promise<{ id: string; byteSize: number }> {
  await assertMember(chatId, userId);
  if (!encrypted && !ALLOWED_IMAGE_MIMES.has(declaredMime)) {
    throw new ApiError(415, "unsupported image type");
  }
  // Encrypted blobs are opaque; store a neutral type so a download can never be
  // coaxed into serving them as an active content type.
  const mime = encrypted ? "application/octet-stream" : declaredMime;

  const res = await query<{ id: string }>(
    `insert into attachments (chat_id, uploader_id, mime, byte_size, encrypted, storage_key)
     values ($1, $2, $3, $4, $5, gen_random_uuid()::text)
     returning id, storage_key`,
    [chatId, userId, mime, bytes.length, encrypted],
  );
  const row = res.rows[0] as unknown as { id: string; storage_key: string };
  await blobStore.put(row.storage_key, bytes);
  return { id: row.id, byteSize: bytes.length };
}

/** Fetch an attachment's bytes, enforcing that the caller is a chat member. */
export async function getAttachmentForUser(
  userId: string,
  attachmentId: string,
): Promise<{ bytes: Buffer; mime: string } | null> {
  const res = await query<AttachmentRow>(
    "select * from attachments where id = $1",
    [attachmentId],
  );
  const row = res.rows[0];
  if (!row) return null;
  await assertMember(row.chat_id, userId); // 403 for non-members
  const bytes = await blobStore.get(row.storage_key);
  if (!bytes) return null;
  return { bytes, mime: row.mime };
}

/** Validate an uploaded-but-unsent attachment belongs to this chat & uploader. */
export async function claimAttachment(
  userId: string,
  chatId: string,
  attachmentId: string,
): Promise<void> {
  const res = await query<{ uploader_id: string; chat_id: string }>(
    "select uploader_id, chat_id from attachments where id = $1",
    [attachmentId],
  );
  const row = res.rows[0];
  if (!row || row.chat_id !== chatId || row.uploader_id !== userId) {
    throw new ApiError(400, "invalid attachment reference");
  }
}

/** Delete an attachment row and its blob (called when its message is deleted). */
export async function deleteAttachment(attachmentId: string): Promise<void> {
  const res = await query<{ storage_key: string }>(
    "delete from attachments where id = $1 returning storage_key",
    [attachmentId],
  );
  const row = res.rows[0];
  if (row) await blobStore.delete(row.storage_key);
}
