-- Friends: mutual, instant, symmetric — one row per unordered pair, same
-- idiom as chats.dm_key (sorted ids = idempotent, no duplicate rows).
create table friendships (
  user_id_a uuid not null references users (id) on delete cascade,
  user_id_b uuid not null references users (id) on delete cascade,
  created_by uuid not null references users (id),
  created_at timestamptz not null default now(),
  primary key (user_id_a, user_id_b),
  constraint friendships_ordered check (user_id_a < user_id_b)
);
create index friendships_b_idx on friendships (user_id_b);

-- Mutes: directed and person-wide (not per-chat). expires_at null =
-- indefinite, same convention as invites.expires_at. Lazily checked at read
-- time wherever consulted — no cron/sweep.
create table mutes (
  muter_id uuid not null references users (id) on delete cascade,
  muted_id uuid not null references users (id) on delete cascade,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (muter_id, muted_id),
  constraint mutes_not_self check (muter_id <> muted_id)
);
create index mutes_muted_idx on mutes (muted_id);
