-- End-to-end encryption (ADR-002 §7). The server only ever stores:
--   * public keys (meant to be public),
--   * private keys ENCRYPTED client-side with a password-derived key,
--   * per-chat AES keys ENCRYPTED to each member's public key (ECDH).
-- Message ciphertext rides the existing messages.content column with
-- content_type = 'application/x-e2ee'.

alter table chats add column is_encrypted boolean not null default false;

create table user_keys (
  user_id uuid primary key references users (id) on delete cascade,
  public_key jsonb not null,
  wrapped_private_key jsonb not null,
  created_at timestamptz not null default now()
);

create table chat_keys (
  chat_id uuid not null references chats (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  encrypted_key jsonb not null,
  created_at timestamptz not null default now(),
  primary key (chat_id, user_id)
);
