# Private Chat

Private, invite-only chat for family and friends. Tauri + Vue 3 desktop client,
Node/TypeScript backend (Fastify + WebSockets), PostgreSQL, Redis pub/sub.
New chats are **end-to-end encrypted** (ECDH P-256 + AES-256-GCM, WebCrypto)
whenever all members have keys — the server stores and relays ciphertext only,
**including shared images**. Threat model: [ADR-002 §7](ADR/adr-002-v1-implementation-amendments.md).

Features: text chat, image/screenshot sharing (paste, drag-drop, or attach),
**spaces** (Discord-style servers with channels and owner/admin/member roles),
edit & permanent delete, typing indicators, read receipts, full-text search,
desktop notifications — all real-time over WebSockets.

- **Full architecture guide** (stack rationale, alternatives, AWS/GCP deployment): [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- **Database map** (Postgres & Redis, table by table, what lives where): [docs/DATABASE_MAP.md](docs/DATABASE_MAP.md)
- **Email/SMTP setup** (how outbound mail is configured, provider gotchas, how to swap clients): [docs/EMAIL_SETUP.md](docs/EMAIL_SETUP.md)
- **Hosting security** (VPS hardening checklist for a self-managed deployment): [docs/HOSTING_SECURITY.md](docs/HOSTING_SECURITY.md)
- Original ADR: [ADR/chat-app-architecture-decisions.md](ADR/chat-app-architecture-decisions.md)
- Implementation decisions: [ADR/adr-002-v1-implementation-amendments.md](ADR/adr-002-v1-implementation-amendments.md)
- **Known open issues** (found during build/e2e testing, not yet fixed): [ISSUES.md](ISSUES.md)

```
app/     Tauri v2 + Vue 3 + TS desktop client (also runs in a plain browser)
server/  Fastify REST + WebSocket server, SQL migrations, admin scripts
```

## Prerequisites

- Node.js ≥ 22, Docker Desktop
- For the desktop shell only: [Rust toolchain](https://tauri.app/start/prerequisites/)
  (the frontend runs fine in a browser without it)

## Run it locally

**Quick start (Windows):** one script brings up Docker, backend, and frontend.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start.ps1   # start everything
powershell -ExecutionPolicy Bypass -File scripts\stop.ps1    # stop everything
```

`start.ps1` starts Docker Desktop if needed, waits for Postgres, bootstraps
`server/.env`, and opens the two dev-server windows. Add `-Background` to run
them headless with logs in `scripts/logs/`. `stop.ps1` kills this repo's dev
servers and stops the containers (data persists; add `-Down` to also remove
them). Then open http://localhost:5173 — with no accounts yet the app offers a
one-time setup page that creates the admin account.

<details><summary>Manual steps (or non-Windows)</summary>

```sh
# 1. Postgres + Redis
docker compose up -d postgres redis

# 2. Backend (applies migrations on boot, listens on http://127.0.0.1:8787)
cd server
copy .env.example .env      # cp on macOS/Linux
npm install
npm run dev

# 3. Frontend
cd ../app
npm install
npm run dev                 # browser dev at http://localhost:5173
# or, with Rust installed:
npm run tauri dev           # desktop window

# 4. Open the app. With no accounts yet it shows a one-time setup page
#    (/#/setup) that creates the admin. Everyone else joins by invite.
```

</details>

Open the app, pick **Join with invite**, and register with the code from step 3.
As admin you'll see an **Invites** button to bring in everyone else.

### Inviting people

Two ways, both one account per code:

- **By email (recommended).** Enter an address in the Invites panel. The server
  emails a verification link; when the recipient clicks it (confirming they own
  the mailbox) their invite code is emailed to them and they land on a
  pre-filled sign-up. The code is withheld until the address is verified, and it
  only registers that same address.
- **By code.** Hit **Generate code** for a plain code to hand out yourself
  (WhatsApp/SMS/etc.) — the original behaviour.

Email delivery uses SMTP (`SMTP_HOST` and friends — see `server/.env.example`).
With `SMTP_HOST` unset, emails and their links are printed to the server log
instead of being sent, so the whole flow works locally without a mail server.
`APP_URL` must point at where users open the app so the emailed links resolve.

## Server commands

| Command | What it does |
|---|---|
| `npm run dev` | dev server with reload (migrates on boot) |
| `npm test` | unit tests (vitest) |
| `npm run smoke` | end-to-end test against a running server: auth, invites, WS delivery, dedupe, unread counts |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run setup-admin` | create the first admin from the CLI (prompts for a password) — same thing the in-app setup page does |
| `npm run invite -- [--admin] [--expires-hours=48]` | mint an invite from the CLI; `--admin` is the recovery path if the admin account is lost (the API never grants admin) |
| `npm run migrate` | apply migrations standalone |

## App commands (in `app/`)

| Command | What it does |
|---|---|
| `npm run dev` | Vite dev server (browser) at http://localhost:5173 |
| `npm run tauri dev` | desktop window (requires Rust toolchain) |
| `npm test` | unit tests (vitest) over the pure client logic |
| `npm run typecheck` | `vue-tsc --noEmit` |
| `npm run build` | typecheck + production build |

## API sketch

- `POST /auth/register` `{inviteCode, email, password, displayName}` · `POST /auth/login` · `POST /auth/refresh` (rotating) · `POST /auth/logout` · `GET /auth/me`
- `POST /auth/forgot-password` `{email}` — always 200 (no account enumeration); emails a reset link if the address has an account · `POST /auth/reset-password` `{token, newPassword}` — single-use, expires after `PASSWORD_RESET_TTL_MINUTES` (default 60), revokes all existing sessions on success
- `POST /auth/verify-invite` `{token}` — confirms an invited email and emails back the code (public; the emailed link lands here)
- `GET /chats` (with unread counts + last message) · `POST /chats` (`{type:"dm"}` idempotent, or `{type:"group"}`)
- `GET /chats/:id/messages?before=|since=|around=&limit=` (keyset pagination / reconnect sync / jump-to-message)
- `POST /chats/:id/messages` `{clientMsgId, content}` (idempotent) · `POST /chats/:id/read`
- `PATCH /chats/:id/messages/:messageId` (author edit) · `DELETE …/:messageId` (author hard delete — row + any attachment blob removed permanently)
- `POST /chats/:id/attachments?mime=&encrypted=` (raw binary, ≤5 MB) · `GET /attachments/:id` (member-only) — image sharing, E2E-encrypted in encrypted chats
- `GET /search?q=` — full-text search across the caller's chats
- `GET/POST/PATCH/DELETE /spaces` · `POST/DELETE /spaces/:id/channels[/:chatId]` · `POST/PATCH/DELETE /spaces/:id/members[/:userId]` — spaces with owner/admin/member roles
- `GET /users` (incl. public keys) · `PUT/GET /me/keys` (E2EE key escrow, write-once) · `POST /admin/invites` (`{email}` = email invite, else manual code) · `POST /admin/invites/:code/resend` · `GET /admin/invites` · `GET /healthz`
- `GET /ws?token=` — events: `ready`, `message.new`, `message.ack`, `message.updated`, `message.deleted`, `chat.created`, `typing`, `read`, `presence`; client sends `message.send`, `read`, `typing`, `ping`

## Deploy (GCP, per the ADR)

1. `docker build -t chat-server ./server` — same image Compose's `--profile full` uses.
2. Push to Artifact Registry, deploy to **Cloud Run** with `min-instances: 1`,
   session affinity on, request timeout 3600s. Set `DATABASE_URL` (Cloud SQL),
   `REDIS_URL` (Upstash), `JWT_SECRET` (Secret Manager), `CORS_ORIGIN=tauri://localhost`.
3. Point the app at it: build with `VITE_API_URL=https://your-service.run.app`.
4. Cloud SQL: enable automated backups; smallest tier is fine at this scale.

## Desktop packaging

```sh
cd app
npm run tauri build   # installers in src-tauri/target/release/bundle/
```

Placeholder icons are generated by `npm run gen-icons`; swap in real art with
`npm run tauri icon <image.png>`.
