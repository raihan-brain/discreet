# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Private, invite-only chat app (family/friends), end-to-end encrypted by
default. Two packages in one repo, no shared workspace tooling — they're
just two directories with their own `package.json`:

```
app/     Tauri v2 (Rust shell) + Vue 3 + TypeScript + Tailwind v4 desktop client
         (also runs as a plain browser app via `npm run dev` — no Rust needed for that)
server/  Fastify 5 + ws + PostgreSQL + Redis backend, plain SQL (no ORM)
ADR/     Architecture decision records (the "why", including rejected alternatives)
docs/    ARCHITECTURE.md, DATABASE_MAP.md, EMAIL_SETUP.md — deep dives, see below
```

Read `docs/ARCHITECTURE.md` before making any structural change — it has the
full frontend/backend/DB/Redis rationale (including *why not* each rejected
alternative) and end-to-end flow diagrams for message send, reconnect, and
invite redemption. `docs/DATABASE_MAP.md` has the full schema and exactly
what lives in Postgres vs. Redis. `docs/EMAIL_SETUP.md` has the outbound
email setup (SMTP config, the pluggable `Emailer` interface, provider
gotchas). `docs/HOSTING_SECURITY.md` has the VPS-hardening checklist for a
self-managed deployment (SSH/firewall/backups) if that path is ever taken
instead of the managed Cloud Run path. Don't duplicate that material here —
this file is command reference + cross-cutting orientation only.

## Commands

### Full stack (Windows quick start)
```powershell
powershell -ExecutionPolicy Bypass -File scripts\start.ps1              # Docker + backend + frontend, one command
powershell -ExecutionPolicy Bypass -File scripts\start.ps1 -Background  # same, headless, logs in scripts/logs/
powershell -ExecutionPolicy Bypass -File scripts\stop.ps1               # stop dev servers + containers (data persists)
```
`start.ps1` is idempotent — safe to re-run. It starts Docker Desktop if
needed, waits for Postgres health, bootstraps `server/.env` from
`.env.example` if missing, then launches both dev servers in their own
windows (or headless with `-Background`).

### Server (`server/`)
```sh
npm run dev          # tsx watch, reload on change, migrates DB on boot — the usual loop
npm run build         # tsc — production build (also gates: catches type errors dev-mode doesn't)
npm run typecheck     # tsc --noEmit
npm test              # vitest run — all unit tests
npx vitest run test/invites.test.ts        # single test file
npx vitest run -t "rejects an unknown token"  # single test by name
npm run smoke          # 109-check live e2e test against a *running* server (see below)
npm run migrate         # apply SQL migrations standalone (server/migrations/*.sql)
npm run setup-admin      # create the first admin from the CLI (prompts for password; refuses once any account exists)
npm run invite -- --admin [--expires-hours=48]   # mint an invite from the CLI (recovery path only — first admin now comes from the in-app setup page)
```
`npm run smoke` needs the full stack up (`npm run dev` + Postgres + Redis)
and hits a live `http://127.0.0.1:8787`. It's the deployment gate — covers
auth, invite lifecycle, token rotation/replay rejection, DM idempotency,
real-time WS delivery between two sockets, dedup, membership enforcement,
unread counts, typing, read receipts, search scoping, edit/delete
authorization, E2EE key escrow + encrypted messaging, encrypted image
attachments, the full spaces/channels/roles lifecycle, contact-scoped
presence, and the friends/mute lifecycle. It is **not** a substitute for
exercising the actual browser UI — see "Known gotchas" below (this
especially matters for mute, whose notification-suppression check only
runs client-side and has no server-observable effect for the smoke script
to assert on).

### App (`app/`)
```sh
npm run dev            # Vite dev server, browser at http://localhost:5173 — no Rust needed
npm run tauri dev       # native desktop window (requires Rust toolchain) — spawns its own Vite dev server via beforeDevCommand, so kill any standalone `npm run dev` on :5173 first or it'll fail with EADDRINUSE
npm run tauri build     # production installer(s) in src-tauri/target/release/bundle/
npm test                # vitest run — unit tests over pure client logic (no DOM/component tests currently)
npm run typecheck       # vue-tsc --noEmit
npm run build           # vue-tsc --noEmit && vite build — this is what CI/deploy should gate on
```
No `vitest.config.ts` in either package — defaults apply (`*.test.ts`
anywhere under `test/`).

### Docker
```sh
docker compose up -d postgres redis      # just the datastores (the normal local-dev loop)
docker compose --profile full up          # + the containerized server image (same one shipped to Cloud Run)
```
Postgres on host port 5432 (standard). Redis on host port **6380** (not
6379 — avoids clashing with any other local Redis; inside the compose
network it's still 6379). The app's own port is **8787** — unrelated to
either DB port.

## Architecture — the cross-file picture

**Backend layout is a strict pipeline:** `routes/` (HTTP surface, zod
validation) → `services/` (business logic + hand-written SQL, one file per
domain: `auth`, `messages`, `chats`, `spaces`, `attachments`, `invites`) →
`ws/hub.ts` (in-memory `Map<userId, Set<socket>>` for local delivery) +
`ws/pubsub.ts` (Redis fanout across instances, or an in-process queue if
`REDIS_URL` is unset — same event shape either way). `lib/` holds crypto,
errors, email. Every module reads config from `config.ts`, never
`process.env` directly.

**The write path that ties Postgres and Redis together** (this is the one
thing you have to read multiple files to piece together): a `services/*.ts`
function commits to Postgres first, then calls `publish()` with
`{ recipients, event }`. Redis's `chat-events` channel fans that out to
*every* server instance; each instance delivers only to its own
locally-connected sockets via `hub.deliver()`. Redis holds zero durable
state — reconnecting clients resync from Postgres (`GET
/chats/:id/messages?since=<id>`), never from Redis. This is why a single
instance works with `REDIS_URL` unset and why going to 2+ instances is a
config change, not a code change.

**First-run setup** (`services/setup.ts`): a fresh DB has no accounts, and
registering needs an invite while minting an invite needs an admin. `GET
/auth/setup-status` + `POST /auth/setup` break that cycle by creating the sole
admin, gated purely on `users` being empty — so the routes go permanently
inert once anyone registers. In production they additionally require
`SETUP_TOKEN` (fail closed: unset means 503, never "open"). Concurrency uses
`pg_advisory_xact_lock`, not `SELECT … FOR UPDATE`, because an empty table has
no row to lock. Admin is **first-user-only**: `POST /admin/invites` hardcodes
`grants_admin` false, and `npm run invite -- --admin` is the deliberate
recovery path. See ADR-003.

**Auth**: 15-min HS256 access JWTs + rotating opaque refresh tokens (stored
SHA-256-hashed, dead-on-replay). Every message read/write is authorized in
the SQL itself (join against `chat_members`), not just in route middleware —
there is no "trust the caller" layer.

**Presence is contact-scoped, not global.** `ws/handler.ts` only tells you
about the online/offline status of users you share a chat with
(`contactIds()` in `services/chats.ts`) — never `recipients: "all"`. Note
`ws/hub.ts`'s socket registry (and therefore `onlineUserIds()`/`isOnline()`)
is per-instance, same scope limitation the rest of the fanout model already
has; irrelevant at single-instance family scale. See ADR-002 §10.

**Friends & mute** (`services/friends.ts`, `services/mutes.ts`): friending
is instant and mutual (no request/accept), doesn't gate DMs (everyone could
already message everyone), and is purely organizational + a mute target.
Mute is person-wide (not per-chat) and **enforced entirely client-side** —
`app/src/stores/friends.ts`'s `isMuted()` gates the desktop `Notification`
call in `stores/chat.ts`'s `maybeNotify()`; the server never filters
`message.new` recipients, so delivery/unread counts are unaffected by mute.
See ADR-002 §11 for the full rationale (including why this deviates from
WhatsApp's actual per-chat-not-per-person mute).

**E2EE**: per-user ECDH P-256 identity keys (private key escrowed
client-side only in password-wrapped form — server never sees a usable
private key), per-chat AES-256-GCM keys wrapped per member. A chat becomes
encrypted automatically the moment every member has a public key on file;
ciphertext rides the existing `messages.content` column
(`content_type = application/x-e2ee...`) — the server schema didn't change
for this. Client-side crypto lives in `app/src/lib/crypto.ts` and
`app/src/lib/e2ee.ts`; server-side it's just opaque bytes.

**Frontend state**: three Pinia stores. `stores/auth.ts` (session, and it
triggers `ensureUserKeys(password)` on login/register — E2EE key
unlock/enrollment happens here, non-blocking). `stores/chat.ts` is the big
one — chats, messages, presence, typing, search, and all encrypt/decrypt
happens at its boundary (`decryptInbound`/`sendMessage`/`sendImage`) so the
rest of the UI only ever sees plaintext. Optimistic sends use a
client-generated `clientMsgId`; the server ack swaps the optimistic message
for the canonical one, and `(chat_id, sender_id, client_msg_id)` is a unique
DB constraint, so retries after a dropped connection can never duplicate.
`stores/friends.ts` (friends list + mutes) is small and mostly passive —
`stores/chat.ts` owns the single WebSocket connection and dispatches
`friend.*`/`mute.*` events into it, rather than each store opening its own
subscription.

**Routing** (`app/src/router.ts`) uses hash history (`/#/...`) deliberately
— identical behavior under Vite dev, `tauri://`, and `file://` origins.

**No `data-testid` attributes anywhere in the Vue templates.** If you're
writing browser automation (Playwright etc.) against this UI, selectors
have to go through labels/roles/text — see "Known gotchas" for the specific
traps that fall out of that (modal scoping, textarea ambiguity, etc.).

## Known gotchas (learned the hard way this session)

- **`npm run smoke` passing is not enough to trust the UI.** It uses Node
  `fetch`, which ignores CORS — a CORS misconfig once silently broke
  delete/edit/E2EE-key-upload in the real browser while all 83 smoke checks
  passed. For UI-layer changes, drive the actual browser (Playwright is not
  installed as a project dependency — install it ad-hoc if needed).
- **`npm run smoke` can't be run twice inside a minute.** `/auth/register` is
  rate-limited to 10/min per IP and one smoke run spends 5 of those, so a
  back-to-back run trips the limiter and fails at `admin registers via invite`
  — which looks like a broken invite flow but is a 429. Wait ~60s between
  runs, and prefer asserting new behaviour by reading state back over adding
  another registration.
- **Windows: `127.0.0.1` vs `localhost` are not interchangeable here.** The
  *backend* binds IPv4 only — use `127.0.0.1:8787`. The Vite *frontend* dev
  server listens IPv6-only — use `localhost:5173`, not `127.0.0.1:5173`
  (connection refused).
- **Windows: Smart App Control can silently kill the Rust toolchain.**
  Unsigned `rustc.exe`/`rustc_driver` DLLs get blocked at launch
  (`STATUS`-style exit code, no crash dialog, no event log entry — looks
  like a broken install but isn't). Check
  `(Get-ItemProperty HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy).VerifiedAndReputablePolicyState`
  — `1` means SAC is enforcing. The only fix is turning SAC off in Windows
  Security, which Microsoft does not support re-enabling without a clean
  Windows reinstall — flag this to the user before touching it, don't just
  do it.
- **`tsx watch` (the `npm run dev` backend) does not reload `.env` on
  change.** Editing `server/.env` requires killing and restarting the
  process, not just waiting for the watcher.
- **`npm run build`/`npm run typecheck` in `server/` can fail even when
  `npm run dev`/`npm test` are fine** — `tsx` and `vitest` transpile without
  full type-checking, so a type error confined to a test file only shows up
  under `tsc`.
- **Repeated local e2e runs accumulate test users** with colliding display
  names (no per-test DB reset), which breaks name-based UI selectors on
  later runs. Reset with:
  `docker exec chat-postgres-1 psql -U chat -d chat -c "TRUNCATE users, invites RESTART IDENTITY CASCADE;"`
- **Invite verification and password-reset links are single-use**
  (`verifyInviteEmail`/`resetPassword` in `server/src/services/`) and expire
  after `INVITE_VERIFY_TTL_HOURS` (12h) / `PASSWORD_RESET_TTL_MINUTES` (60m)
  respectively. If real users start reporting "I only clicked once but it
  says already used," suspect a corporate email security scanner
  pre-visiting the link, not a bug — see `docs/EMAIL_SETUP.md`. A successful
  password reset also revokes every existing refresh token for that user —
  expected, not a session-management bug.
- Known **open issues** (build/typecheck bug, a minor a11y nit) are tracked
  in `ISSUES.md` at the repo root — check there before re-diagnosing
  something that's already written up.
- **The built Windows `.exe`'s actual origin is `http://tauri.localhost`,
  not `tauri://localhost`.** Tauri v2 on Windows serves the bundled
  frontend through WebView2, whose custom-protocol handling requires an
  `http(s)` scheme — so despite `tauri://localhost` being the name you'd
  expect (and what v1 used), the real `Origin` header the desktop app sends
  is `http://tauri.localhost`. If `CORS_ORIGIN` only lists
  `tauri://localhost`, every request from the built app silently fails:
  the preflight `OPTIONS` still returns `204`, but with no
  `Access-Control-Allow-Origin` header, so the browser (WebView2) drops the
  real request before it ever reaches the server — no error surfaces
  server-side, and login/register/forgot-password all just appear to do
  nothing. `server/.env`/`.env.example` now list both origins
  (`http://localhost:5173,http://tauri.localhost,tauri://localhost`); if
  this resurfaces, check the preflight response's
  `Access-Control-Allow-Origin` header for the actual origin in play
  before assuming it's a credentials problem.
- **`App.vue`'s `watch(() => auth.isAuthenticated, ...)` must check
  `router.currentRoute.value.meta.requiresAuth` before redirecting to
  `/login`.** An earlier version redirected unconditionally on any
  `isAuthenticated === false`, which — because the watcher's `immediate`
  callback can fire before the router finishes resolving the initially
  requested URL — hijacked every public route (`/verify-invite`,
  `/reset-password`) away from the actual emailed link on a cold, logged-out
  page load. If a public route starts silently bouncing to `/login` again,
  this is the first place to look.
- **Vue Router reuses the component instance, not `onMounted`, when
  navigating between two URLs that resolve to the same route** (e.g.
  `/reset-password` → `/reset-password?token=...`) — only the reactive
  props/route change, so any `onMounted`-only logic that reads
  `route.query` will miss a token/param that arrives after the first
  mount. `ResetPasswordView.vue` hit this for real; the fix is a
  `watch(() => route.query.whatever, ..., { immediate: true })` instead of
  `onMounted`. Same trap would apply to `VerifyInviteView.vue` if it were
  ever navigated to twice in one SPA session instead of always being a
  fresh page load.
