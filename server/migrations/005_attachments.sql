-- Image/media sharing (ADR-002 §8). The blob bytes live in the pluggable blob
-- store (local disk by default); this table is only metadata. For encrypted
-- chats the stored bytes are ciphertext (encrypted client-side with the chat
-- key), so the server never sees the image — mirroring message E2EE.

create table attachments (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references chats (id) on delete cascade,
  uploader_id uuid not null references users (id) on delete cascade,
  mime text not null,
  byte_size integer not null,
  encrypted boolean not null default false,
  storage_key text not null,
  created_at timestamptz not null default now()
);
create index attachments_chat_idx on attachments (chat_id);

-- A message may carry at most one attachment; an attachment backs at most one
-- message (partial unique index — many NULLs allowed).
alter table messages
  add column attachment_id uuid references attachments (id) on delete set null;
create unique index messages_attachment_id_uidx
  on messages (attachment_id) where attachment_id is not null;
