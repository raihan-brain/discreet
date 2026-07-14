create extension if not exists pgcrypto;

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  password_hash text not null,
  display_name text not null,
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index users_email_lower_idx on users (lower(email));

create table invites (
  code text primary key,
  created_by uuid references users (id),
  used_by uuid references users (id),
  grants_admin boolean not null default false,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  used_at timestamptz
);

create table chats (
  id uuid primary key default gen_random_uuid(),
  is_group boolean not null default false,
  title text,
  -- For DMs: the two member ids sorted and joined, so "open DM with X" is idempotent.
  dm_key text unique,
  created_by uuid references users (id),
  created_at timestamptz not null default now()
);

create table chat_members (
  chat_id uuid not null references chats (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  joined_at timestamptz not null default now(),
  last_read_message_id bigint not null default 0,
  primary key (chat_id, user_id)
);
create index chat_members_user_idx on chat_members (user_id);

create table messages (
  -- bigint identity: strictly increasing, enables keyset pagination and
  -- "give me everything since id X" reconnect sync.
  id bigint generated always as identity primary key,
  chat_id uuid not null references chats (id) on delete cascade,
  sender_id uuid not null references users (id),
  client_msg_id uuid not null,
  content text not null,
  content_type text not null default 'text/plain',
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  -- Idempotent sends: a client retry after a dropped connection is a no-op.
  unique (chat_id, sender_id, client_msg_id)
);
create index messages_chat_id_idx on messages (chat_id, id desc);

create table refresh_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index refresh_tokens_user_idx on refresh_tokens (user_id);
