-- Spaces: Discord-guild-shaped grouping (ADR-002 §9), scaled for this app.
-- A space owns channels; channels are ordinary chats with space_id set, and
-- membership is MATERIALIZED into chat_members when people join/leave the
-- space — so unread counts, read receipts, fanout, and search keep working
-- with zero changes to the message layer.

create table spaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  owner_id uuid not null references users (id),
  created_at timestamptz not null default now()
);

create table space_members (
  space_id uuid not null references spaces (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  -- Simple three-tier roles instead of Discord's permission bitfields:
  -- owner: everything; admin: manage channels/members; member: chat.
  role text not null default 'member' check (role in ('owner', 'admin', 'member')),
  joined_at timestamptz not null default now(),
  primary key (space_id, user_id)
);
create index space_members_user_idx on space_members (user_id);

alter table chats
  add column space_id uuid references spaces (id) on delete cascade;
create index chats_space_idx on chats (space_id);
