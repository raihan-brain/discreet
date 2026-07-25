-- Email-delivered invites with an ownership-verification gate.
--
-- Flow: an admin creates an invite targeting an email address. The code is
-- minted up front but withheld — we email a verification link first, and only
-- once the recipient clicks it (proving they control the mailbox) is the invite
-- code emailed to them. Codes created via the CLI / "generate" button leave all
-- of these null and behave exactly as before.
alter table invites
  add column email             text,
  add column verify_token_hash text,
  add column verify_expires_at timestamptz,
  add column verified_at       timestamptz,
  add column sent_at           timestamptz;

-- One live verification token per hash; null tokens (manual invites) are exempt.
create unique index invites_verify_token_idx
  on invites (verify_token_hash)
  where verify_token_hash is not null;

-- Look up outstanding invites for an address (case-insensitive).
create index invites_email_idx
  on invites (lower(email))
  where email is not null;
