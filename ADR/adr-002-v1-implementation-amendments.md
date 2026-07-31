# ADR-002 — v1 Implementation Amendments

**Status:** Accepted (implemented in v1 scaffold)
**Date:** 2026-07-14
**Amends:** [chat-app-architecture-decisions.md](chat-app-architecture-decisions.md)

The original ADR is sound at the stack level. Review surfaced gaps that bite chat apps
specifically — message ordering, delivery semantics, reconnect sync, and auth-token
lifecycle. This ADR records the concrete decisions made while building v1.

## 1. Auth & token lifecycle (was unspecified)

- **Short-lived access JWT (15 min) + rotating refresh tokens (30 days).** A single
  long-lived JWT can't be revoked; refresh tokens are opaque random values stored
  **hashed (SHA-256)** in Postgres and rotated on every use, so a stolen refresh token
  is single-use and revocable.
- **Password hashing: scrypt** (`node:crypto`, N=2^15, r=8, p=1) — OWASP-acceptable,
  zero native-module build headaches (relevant for Windows dev + Alpine Docker).
  Argon2id is a fine later swap; the hash string is self-describing (`scrypt$N$r$p$salt$hash`).
- **Login/register/refresh are rate-limited** (per-IP). Invite-only doesn't stop
  credential stuffing against the login endpoint.
- **WebSocket auth**: access token passed at connect time and verified before the
  socket joins the hub. Browsers can't set headers on WS upgrades; over WSS this is
  acceptable for v1 (one-time WS tickets are the later hardening step).

## 2. Data model fixes

- **`messages.id` is a `bigint` identity**, not UUID: strictly increasing, which gives
  free **keyset pagination** (`?before=<id>`) and cheap "sync everything since id X"
  after a reconnect. Offset pagination is ruled out.
- **Idempotent sends**: clients attach a `client_msg_id` (UUID); unique constraint
  `(chat_id, sender_id, client_msg_id)` makes retries after a dropped connection safe —
  no duplicate messages.
- **`chats` gains `title` and `dm_key`**: the original model had no chat name, and no
  way to prevent duplicate DMs. `dm_key` (sorted pair of user ids, unique) makes
  "open DM with X" idempotent.
- **`chat_members.last_read_message_id`** — unread counts and read tracking, which any
  chat UI needs on day one.
- **`invites` gain `expires_at` and `grants_admin`**; redemption runs in a transaction
  with `SELECT … FOR UPDATE` so a code can't be redeemed twice concurrently.
- **`messages` gain `content_type`, `edited_at`, `deleted_at`** — cheap now, painful to
  retrofit; `content_type` also future-proofs for E2EE ciphertext (Phase 4) and media
  pointers (Phase 2).
- **`users.is_admin`** — the admin needs to mint invites through the API, not by hand-
  editing the DB (original flow said "manual DB insert"; that stays possible via a CLI
  script but isn't the primary path).

## 3. Real-time & delivery semantics (was unspecified)

- **`ws` over Socket.io** (decision the original ADR left open): Socket.io's fallbacks
  and room abstraction aren't needed — Cloud Run supports WebSockets natively, and
  fanout goes through Redis anyway. `ws` is smaller and protocol-transparent.
- **Cloud Run closes WebSockets at its request timeout (max 60 min)** — this is a hard
  platform behavior, so the client implements **auto-reconnect with exponential backoff
  + jitter**, and the server sends protocol-level pings (30 s) to reap dead sockets.
- **Reconnect sync**: after reconnecting, the client refetches chats and pages messages
  `since` the last id it has — combined with idempotent sends, this gives at-least-once
  delivery with client-side dedupe.
- **Fanout**: the sending instance resolves recipient user ids and publishes one event
  to Redis pub/sub; every instance delivers to its locally connected sockets. If
  `REDIS_URL` is unset the hub falls back to an in-process bus (correct for
  single-instance dev/deploys).
- **Acks**: every send is acknowledged (`message.ack` with the canonical stored
  message), so the client can reconcile optimistic UI.

## 4. Operational gaps

- **Migrations are versioned SQL files** applied by a tiny runner with a
  `schema_migrations` table — no hand-run DDL.
- **`/healthz`** endpoint (checks DB) for Cloud Run health checks.
- **Structured logging** via Fastify's built-in pino.
- **Config via env vars only** (12-factor); `JWT_SECRET` etc. go in GCP Secret Manager
  in prod, `.env` locally. The server refuses to boot with the placeholder secret in
  production.
- **Docker Compose** for local Postgres + Redis so dev matches prod topology.
- Cloud SQL: enable automated backups and require TLS (deploy-time config, noted here
  so it isn't forgotten).

## 5. Explicitly deferred (not gold-plating v1)

- Email verification (invite-only makes it low-value), push notifications (v1.1 has
  in-app desktop notifications only), one-time WS tickets, presence backed by Redis
  TTL keys (v1 presence is best-effort broadcast).

## 6. v1.1 additions (2026-07-15)

Implemented after the initial scaffold, same verification bar (smoke-tested e2e):

- **Message edit & hard delete** — author-only. Deletes are **permanent**: the row is
  removed from Postgres entirely — no tombstone, no retained content or metadata
  (privacy decision; the only residual copies are in DB backups until they rotate).
  Edits broadcast as `message.updated`, deletes as `message.deleted` carrying the
  chat's new latest message for sidebar previews.
- **Typing indicators** — ephemeral WS events, throttled client-side (2 s), never
  persisted; TTL-expired on the client (3.5 s).
- **Read receipts** — `markRead` broadcasts only when the position advances;
  per-member read state (`memberReads`) rides on the chat DTO; UI shows "Seen" in DMs.
- **Full-text search** — Postgres `tsvector` GIN index ('simple' config — no language
  stemming), membership-scoped, deleted messages excluded; `?around=<id>` message
  window enables jump-to-result, with live appends suspended while the view is
  detached from the newest message ("Jump to latest" to reattach).
- **Client niceties** — desktop notifications (only when the chat isn't focused),
  unread count in the window title, day dividers, links rendered as anchors without
  `v-html` (XSS-safe), auto-growing composer.

## 7. End-to-end encryption (v1.2, 2026-07-15)

New chats are E2E-encrypted whenever every member has published keys. The server
stores and relays **ciphertext only** for those chats (verified in the smoke test by
reading the raw `messages` row).

**Scheme** (`app/src/lib/crypto.ts`, WebCrypto only):

- Per-user **ECDH P-256 identity keypair**, generated client-side at first
  login/register. The private key is escrowed on the server **only** in
  password-wrapped form: AES-256-GCM under a PBKDF2-SHA256 key (310k iterations,
  random salt) derived from the login password. Any device unlocks it at sign-in;
  key registration is **write-once** (silently swapping a user's keys is exactly the
  attack a malicious server would try).
- Per-chat **AES-256-GCM key**, generated by the chat creator and wrapped for each
  member ECIES-style (ephemeral ECDH → AES-GCM), stored per `(chat, member)`.
- Messages: AES-GCM, `content = b64(iv).b64(ct)`, `content_type =
  application/x-e2ee`. Edits re-encrypt; deletes remove the row as usual.

**Threat model — what this DOES protect against:**

- Database dumps, stolen backups, disk access at the hosting provider.
- A passive/curious server operator reading messages, previews, or search indexes
  (encrypted chats are simply absent from FTS — ciphertext doesn't tokenize).
- Redis/pub-sub snooping (events carry ciphertext).

**What it does NOT protect against (deliberate v1 limits, documented for honesty):**

- **An actively malicious server** could serve a fake public key for a member at
  chat-creation time (classic MITM). Fix: out-of-band key verification (safety
  numbers) — roadmap.
- **Password capture at login**: authentication still sends the password to the
  server, which could theoretically capture it and unwrap the escrowed private key.
  Fix: PAKE (OPAQUE/SRP) so the password never leaves the client — roadmap.
- **No forward secrecy**: one static key per chat; a leaked chat key decrypts that
  chat's history. Fix: Double Ratchet (libsignal) — roadmap.
- Device compromise: the unlocked private key lives in `localStorage` alongside the
  auth tokens (same trust level); the Tauri OS-keychain is the storage upgrade path.

Chats created before a member had keys stay plaintext (marked in the UI); the "new
chat" dialog states clearly whether the chat will be encrypted.

## 8. Image sharing (v1.3, 2026-07-15)

Phase 2 of the roadmap (media sharing), built to the same bar and — crucially —
**end-to-end encrypted in encrypted chats**, so the server never sees the image.

**Storage.** Blob bytes live behind a pluggable `BlobStore` interface
(`server/src/lib/blobStore.ts`); the default `LocalBlobStore` writes to
`STORAGE_DIR` (a two-char-sharded directory tree). An S3/GCS implementation is a
drop-in — nothing else in the app touches storage. **Note for Cloud Run**: the
container filesystem is ephemeral, so a real deploy needs a mounted volume or an
object-store BlobStore. Only metadata (mime, size, encrypted flag, storage key)
is in Postgres (`attachments` table); a `messages.attachment_id` FK links them
1:1 (partial unique index).

**Flow.** Client downscales oversized images (canvas re-encode to JPEG, long edge
≤ 2048px) to fit the 5 MB limit, then:

- *Encrypted chat*: encrypt the bytes with the **chat key** (AES-GCM, `iv‖ct`),
  upload as `application/octet-stream`; the image descriptor (real mime,
  dimensions, caption) travels as the message content, itself encrypted
  (`application/x-e2ee-attachment`). The server stores and serves only
  ciphertext; recipients download and decrypt client-side to an object URL.
- *Plaintext chat*: bytes uploaded as-is (mime allow-listed to png/jpeg/gif/webp);
  descriptor is plain JSON (`application/x-attachment`).

**Guarantees (all smoke-tested):** uploads/downloads are membership-checked;
non-image mimes are rejected in plaintext chats; the stored blob for an encrypted
chat contains no plaintext pixels; **hard-deleting a message also deletes its
blob** (privacy — consistent with §6); downloads set `nosniff` + `inline` and
encrypted blobs are always typed `application/octet-stream` so they can't be
served as active content. Attachment messages are excluded from full-text search.

**Limits / deferred:** images only (not arbitrary files); no server-side
thumbnails (can't thumbnail ciphertext server-side anyway — clients render scaled);
orphaned attachments (uploaded but never sent) aren't swept yet.

## 9. Spaces — guild-like grouping (v1.4, 2026-07-15)

Discord's guild *shape* (space → channels → members with roles) without its
50-bit permission bitfields — three roles suffice at this scale:

| Role | Can |
|---|---|
| owner | everything; delete space; promote/demote admins; cannot leave (delete instead) |
| admin | create/delete channels, add members, remove *members* (not admins), rename space |
| member | chat, leave |

Only the owner can remove an admin (Discord's role-hierarchy rule, collapsed to
one level). Roles live on `space_members.role`; channels are ordinary `chats`
rows with `space_id` set.

**Key decision — materialized channel membership.** Joining a space inserts
`chat_members` rows for every channel (and channel creation inserts rows for
every member) instead of deriving membership at query time. This keeps the
entire message layer — unread counts, read receipts, WS fanout, permission
checks, search scoping — completely unchanged. The cost (N×M rows) is trivial
at family scale; the derived-membership refactor stays available if a space
ever has thousands of members.

**E2EE boundary:** space channels are server-visible (like Discord's guild
channels) because fluid membership and static chat keys don't mix — key
distribution to every future joiner is unsolved here by design. DMs and private
groups remain E2EE. The UI never shows a lock on channels.

**Events:** `space.updated`/`space.removed` carry only ids — clients refetch,
because the space DTO is per-recipient (`myRole`). Channel deletion emits
`chat.deleted`. Deleting channels/spaces purges attachment blobs (hard-delete
consistency with §6/§8).

**Deferred:** per-channel overwrites (private channels), space-scoped invite
codes, admin deletion of others' messages, channel reordering/categories.

## 10. Presence privacy scoping (v1.5, 2026-07-30)

**Problem found:** presence (`online`/`offline`) was broadcast with
`recipients: "all"` — every connected user learned every other user's
online status, including people they'd never shared a chat with. Not
appropriate for an app whose whole premise is a private, invite-gated
circle where not everyone necessarily knows everyone.

**Fix:** presence is now scoped to *contacts* — anyone you share at least
one chat (DM, group, or space channel) with. `services/chats.ts` gained
`contactIds(userId)`, a single query over `chat_members` (a self-join,
since space-channel membership is already materialized there — see §9).
`ws/handler.ts` uses it in three places: the connect/disconnect broadcast
recipients, and the `ready` snapshot is filtered to online users who are
contacts. `ws/hub.ts` gained `isOnline(userId)` for a synchronous local
check.

**Edge case handled:** creating a brand-new DM makes two users contacts of
each other *right now*, but neither gets a presence update from the
other's *next* connect/disconnect toggle (that toggle is scoped to
contacts as of its own time). `createDm()` in `services/chats.ts` syncs
each side's current online status at chat-creation time so the DM's
online indicator is correct immediately, not just after the next
reconnect.

**Known limitation, unchanged from before this fix:** `hub.ts`'s socket
registry is per-instance (see §3's fanout model) — the `ready` snapshot
only reflects users connected to the *same* server instance. Irrelevant
at family scale (single instance, `REDIS_URL` unset); would need
attention if presence is ever made instance-agnostic under horizontal
scaling.

Regression coverage lives in `scripts/smoke.ts`: a registered stranger
with no shared chat must not appear in another user's `ready` snapshot,
and must not trigger a presence event to users who aren't their contacts.

## 11. Friends & mute (v1.6, 2026-07-30)

Two new tables, `friendships` and `mutes` (`migrations/009_friends_and_mutes.sql`),
plus `services/friends.ts` / `services/mutes.ts` and their route files.

**Friends are instant and mutual, no request/accept step.** Everyone in
this app is already invite-vetted and can already DM anyone (`GET
/users`) — friending doesn't gate anything, it's a lightweight, symmetric
relationship used for organizing a "people I know" list and as a mute
target. One row per unordered pair (`user_id_a < user_id_b`), the same
"sorted pair = idempotent" idiom as `chats.dm_key`. Unfriending doesn't
touch existing chats or revoke DM ability.

**Mute is person-wide, not per-chat**, and directed (`mutes.muter_id` →
`muted_id`): muting someone silences them in your DM *and* in any group
chat/space channel you both belong to; other members of those chats still
notify normally. This is a deliberate deviation from WhatsApp's actual
behavior (which mutes a *chat*, not a *person*) — chosen because "stop
this specific person from bothering me everywhere" was the explicit ask.

**Mute enforcement is entirely client-side.** `expiresAt` (null =
indefinite, same lazy-expiry convention as `invites.expires_at` — no cron
sweep) is only ever consulted by `app/src/stores/friends.ts`'s
`isMuted()`, called from `maybeNotify()` in `stores/chat.ts` right before
the desktop `Notification` call. The server never filters `message.new`
recipients for mute — message delivery, unread counts, and the title-bar
badge are **unaffected** by mute; only the OS notification popup/sound is
suppressed. This was a conscious choice over server-side recipient
filtering: it keeps the well-tested message pipeline
(`services/messages.ts`) completely untouched, and matches actual
WhatsApp behavior (a muted chat still shows unread, it just doesn't ping
you) rather than the more aggressive "fully invisible" alternative.

**Friendship and mute are decoupled on purpose.** Muting doesn't require
an active friendship, and unfriending someone doesn't delete an existing
mute of them — it just becomes visible only in the "Muted" tab (not the
"Friends" tab) so it's never orphaned somewhere the user can't find it to
undo.

**Duration presets** (`"1h" | "1d" | "forever"`) map to
`now() + make_interval(secs => $n)` / `null`, parameterized (not
string-interpolated) per this codebase's existing `make_interval`
convention in `services/auth.ts`.

**New WS events**: `friend.added`/`friend.removed` (pushed to the *other*
party only — the actor gets the result from their own REST response, same
pattern as `chat.created`), `mute.updated`/`mute.removed` (pushed to the
*muter's own* other sessions/devices for multi-device sync, the same
"recipients include the actor" pattern the `read` event already uses).

**Deferred:** no friend-request/accept flow, no "block" (distinct from
mute — a block would also prevent messaging), no server-side push
suppression for users with no active session (mute only matters to a live
desktop notification, so this doesn't apply), no bulk/"mute all" action.
