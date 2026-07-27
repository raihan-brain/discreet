-- Self-service password reset via emailed link.
--
-- One live reset token per user, stored hashed (same pattern as invite
-- verification tokens and refresh tokens — a DB read alone can't produce a
-- working link). Consumed atomically and cleared on use, so a link only
-- ever works once; a fresh request overwrites any still-outstanding token.
alter table users
  add column reset_token_hash text,
  add column reset_expires_at timestamptz;

create unique index users_reset_token_idx
  on users (reset_token_hash)
  where reset_token_hash is not null;
