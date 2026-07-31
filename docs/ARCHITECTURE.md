# Architecture — Private Chat

A private, invite-only chat application for family and friends. Desktop-first
(Tauri), real-time (WebSockets), self-hosted on a single small cloud footprint
(~$15–20/month), and deliberately built so it can grow into media sharing,
calls, and end-to-end encryption without a rewrite.

Companion documents:
[original ADR](../ADR/chat-app-architecture-decisions.md) ·
[ADR-002 implementation amendments](../ADR/adr-002-v1-implementation-amendments.md) ·
[README (setup & API)](../README.md) ·
[Database map (Postgres & Redis, table by table)](DATABASE_MAP.md) ·
[Email/SMTP setup](EMAIL_SETUP.md) ·
[Hosting security (self-managed VPS checklist)](HOSTING_SECURITY.md) ·
[CLAUDE.md (AI agent orientation + commands)](../CLAUDE.md)

---

## 1. System overview

```
                        ┌────────────────────────────────────────────────┐
                        │                 Cloud (GCP / AWS)              │
                        │                                                │
 ┌──────────────────┐   │   ┌────────────────────────────────────────┐   │
 │  Tauri Desktop   │   │   │   API + WebSocket server (container)   │   │
 │  App             │◄──┼──►│   Node.js 24 · TypeScript · Fastify 5  │   │
 │                  │HTTPS  │                                        │   │
 │  Vue 3 + Pinia   │ WSS   │   REST: auth, invites, chats,          │   │
 │  Tailwind CSS    │   │   │         messages, search, admin        │   │
 │  Rust shell      │   │   │   WS:   real-time events               │   │
 └──────────────────┘   │   └───────┬───────────────────┬────────────┘   │
                        │           │                   │                │
 (also runs as a plain  │   ┌───────▼────────┐   ┌──────▼─────────┐      │
  browser app during    │   │  PostgreSQL 16 │   │  Redis 7       │      │
  development)          │   │                │   │                │      │
                        │   │  users, chats, │   │  pub/sub event │      │
                        │   │  messages,     │   │  fanout across │      │
                        │   │  invites,      │   │  server        │      │
                        │   │  refresh_tokens│   │  instances     │      │
                        │   └────────────────┘   └────────────────┘      │
                        └────────────────────────────────────────────────┘
```

**Repository layout**

```
app/       Desktop client — Tauri v2 shell + Vue 3 + TypeScript + Tailwind
server/    Backend — Fastify REST + WebSocket, SQL migrations, admin CLI,
           unit tests, 106-check end-to-end smoke test, Dockerfile
ADR/       Architecture decision records
docs/      This document
docker-compose.yml   Local Postgres + Redis (+ optional containerized server)
```

**Core principles**

- **12-factor**: all config via environment variables; the same container image
  runs locally, on GCP, or on AWS unchanged.
- **No vendor SDKs in application code**: the app talks to Postgres over the
  `pg` wire protocol and Redis over the Redis protocol. Nothing imports a GCP
  or AWS library — this is what makes §7 and §8 both short.
- **Boring where possible, careful where it matters**: the novel engineering
  budget went into chat-specific correctness (idempotent delivery, reconnect
  sync, token rotation), not into exotic infrastructure.

---

## 2. Frontend

### What it is

| Piece | Choice | Role |
|---|---|---|
| Shell | **Tauri v2** (Rust) | Native desktop window, installers, future OS-keychain & E2EE crypto home |
| Framework | **Vue 3** (Composition API) + **TypeScript** | UI |
| State | **Pinia** | Auth store + chat store (chats, messages, presence, typing) + friends store (friends list, mutes) |
| Styling | **Tailwind CSS v4** | Utility-first styling, design tokens via `@theme` |
| Router | **vue-router** (hash history) | Works identically on `http://`, `tauri://`, `file://` origins |
| Build | **Vite 6** | Dev server + production bundling |

The frontend is a plain web app at heart: it talks to the backend with `fetch`
and a native `WebSocket`. The Rust layer is intentionally thin in v1 — that is
deliberate headroom, not waste: OS-keychain token storage and client-side E2EE
crypto (roadmap phase 4) belong in exactly that layer.

Client behaviors worth knowing about (all in `app/src/stores/chat.ts` and
`app/src/lib/`):

- **Optimistic sends** — messages render instantly with a `pending` flag and a
  client-generated UUID (`clientMsgId`); the server ack swaps in the canonical
  message. Retries can never duplicate (see §5).
- **Auto-reconnect** — exponential backoff with jitter; on reconnect the client
  refetches the chat list and backfills the open chat with `?since=<last id>`.
- **Transparent token refresh** — a single-flight refresh on any 401, then the
  original request is retried once.
- **Search + jump-to-message** — results load a `?around=<id>` window; live
  appends are suspended while "detached" from the newest message.
- Desktop notifications, unread count in the window title, typing indicators,
  read receipts ("Seen"), day dividers, linkified URLs (rendered as text parts,
  never `v-html` — XSS-safe by construction).

### Why Tauri (and not the alternatives)

| Alternative | Why not |
|---|---|
| **Electron** | Ships a full Chromium + Node runtime per app: ~150–250 MB installers and ~10× the memory of Tauri, which uses the OS webview (WebView2 on Windows, WebKit on macOS/Linux). For a family app downloaded by non-technical relatives, a ~10 MB installer matters. Tauri's Rust core is also a natural, memory-safe home for future crypto work; Electron would put that in Node. |
| **Native (Swift/WinUI/Qt)** | Two or three separate codebases for a solo maintainer, and no code sharing with a potential future web/mobile client. |
| **Flutter** | Capable, but a different language (Dart) with a smaller chat/web ecosystem, and no reuse of web knowledge. The team (of one) already writes TypeScript on the backend. |
| **Plain web app only** | Remains available for free — the same code runs in a browser during development. But a desktop app gives an installable presence, notifications that survive tab closure, and the E2EE story needs client-held keys somewhere better than `localStorage`. |

### Why Vue 3 (and not the alternatives)

| Alternative | Why not |
|---|---|
| **React** | Perfectly viable; Vue was chosen for its lighter mental model (reactivity without dependency arrays/memoization discipline) and single-file components. For a solo project, "the framework nudges you toward the right structure" beats "maximum ecosystem breadth". |
| **Angular** | Heaviest learning curve and most ceremony of the three; its strengths (DI, enforced structure, large-team conventions) solve problems this project doesn't have. |
| **Svelte** | Genuinely attractive for app size, but a smaller ecosystem and the maintainer's familiarity favored Vue. This choice is closer to a coin-flip than the others. |

### Why Tailwind (and not the alternatives)

Scoped-CSS-per-component was the v1 starting point and worked; Tailwind
replaced it because (a) design tokens live in one `@theme` block instead of
scattered CSS variables, (b) state-dependent styling moves into `:class`
bindings next to the logic that drives it, and (c) there is no growing pile of
bespoke class names to keep consistent. Component libraries (Vuetify, Quasar)
were rejected — a chat UI is custom enough that fighting a library's opinions
costs more than writing ~15 kB of utilities.

---

## 3. Backend

### What it is

| Piece | Choice | Role |
|---|---|---|
| Runtime | **Node.js ≥ 22** + **TypeScript** (strict) | One language across the whole stack |
| HTTP framework | **Fastify 5** | REST routes, schema-driven plugins, pino logging built in |
| WebSockets | **`ws`** via `@fastify/websocket` | Real-time event push |
| Validation | **zod** | Every request body, query, param, and WS frame is parsed before use |
| Auth tokens | **jose** (JWT HS256) + rotating opaque refresh tokens | See §5 |
| Passwords | **scrypt** via `node:crypto` | No native modules, OWASP-acceptable parameters |
| DB driver | **pg** (node-postgres), hand-written SQL | No ORM |
| Redis client | **ioredis** | Pub/sub only |

Layout: `routes/` (HTTP surface) → `services/` (business logic + SQL) →
`ws/` (connection hub, pub/sub bus) → `lib/` (crypto, errors). Migrations are
plain SQL files applied by a ~50-line runner with a `schema_migrations` table,
run at boot and standalone.

### Why Node + Fastify (and not the alternatives)

| Alternative | Why not |
|---|---|
| **Firebase / Firestore (BaaS)** | The strongest competitor for v1 speed, rejected for two structural reasons. (1) *Pricing shape*: Firestore bills per document read, and group chat is a read amplifier — every message fans out to N member reads; costs scale with chattiness, not with users. (2) *Exit cost*: outgrowing Firestore (custom presence, search, E2EE relay semantics) means a full rewrite. A Postgres+WS+Redis design is how Slack/Discord-class systems actually work, and scales by resizing, not redesigning. |
| **Express** | The default choice, but Fastify is faster, has first-class async/await error handling, structured logging (pino) out of the box, and a plugin/decorator model that made the `authenticate`/`requireAdmin` guards clean. Express in 2026 offers familiarity and nothing else this project needs. |
| **NestJS** | Brings DI containers, decorators, and module ceremony designed for large teams; on a codebase this size it roughly doubles the files per feature for no gain. |
| **Go / Elixir (Phoenix)** | Both technically excellent for chat (Phoenix channels especially). Rejected for stack unification: one language across FE/BE means shared DTO shapes, one toolchain, faster solo iteration. Node's event loop comfortably handles thousands of mostly-idle WebSockets, which is orders of magnitude beyond family scale. |
| **Socket.io** (vs `ws`) | Socket.io's value is legacy-browser fallbacks (long-polling) and a room abstraction. Fallbacks are irrelevant (the client is a modern webview we control), and rooms are already handled by our Redis fanout with recipient lists. `ws` is smaller, protocol-transparent (plain JSON frames, easy to test with any WS client), and doesn't lock the wire format to a library. |

### Notable backend semantics

- **Idempotent message sends** — unique `(chat_id, sender_id, client_msg_id)`;
  a retry after a dropped connection returns the already-stored message
  instead of inserting a duplicate. Delivery is at-least-once with client
  dedupe → effectively exactly-once for users.
- **Keyset pagination** — `messages.id` is a monotonically increasing `bigint`
  identity, so `?before=`, `?since=` (reconnect sync), and `?around=`
  (jump-to-search-hit) are all trivial index range scans. Offset pagination is
  ruled out by design.
- **Hard deletes** — deleting a message removes the row (`DELETE`), broadcasts
  `message.deleted`, and leaves no tombstone or metadata (privacy decision,
  ADR-002 §6). The only residual copies live in DB backups until rotation.
- **Rate limiting** on register/login/refresh — invite-only does not stop
  credential stuffing against the login endpoint.
- **Full-text search** — Postgres `tsvector` + GIN index, membership-scoped in
  the query itself (a user can only ever search chats they belong to).

---

## 4. Database — PostgreSQL

### Schema (v1.1)

| Table | Purpose | Key details |
|---|---|---|
| `users` | Accounts | Case-insensitive unique email (`lower(email)` index), scrypt hash, `is_admin` |
| `invites` | Gated signup | Single-use, optional expiry, `grants_admin`; redeemed inside a transaction with `SELECT … FOR UPDATE` so a code can't be double-spent concurrently |
| `chats` | DM & group containers | `dm_key` = sorted member-id pair, `UNIQUE` — "open DM with X" is idempotent at the schema level |
| `chat_members` | Membership | `last_read_message_id` per member → unread counts and read receipts |
| `messages` | Content | `bigint` identity PK; `(chat_id, sender_id, client_msg_id)` unique for idempotency; GIN FTS index; `(chat_id, id desc)` index for pagination |
| `refresh_tokens` | Sessions | SHA-256 hash only (a DB leak doesn't leak usable tokens), expiry, revocation |
| `schema_migrations` | Migration ledger | Applied filenames |

### Why PostgreSQL (and not the alternatives)

| Alternative | Why not |
|---|---|
| **Firestore / DynamoDB** | Document/KV stores make the easy parts easy and the important parts hard: unread counts, membership-scoped search, "unique DM per pair", and transactional invite redemption are all either N queries, denormalized counters to keep consistent by hand, or impossible without bolt-on services. Postgres does each in one statement with real constraints. Pricing shape (per-read) is also wrong for chat, per §3. |
| **MongoDB** | Same modeling arguments as above but self-managed; chat data is relational (members ↔ chats ↔ messages), and the "flexible schema" benefit is a non-benefit when zod already enforces shapes at the API edge. |
| **MySQL/MariaDB** | Would work. Postgres won on built-in full-text search (GIN + `tsvector` — no Elasticsearch sidecar for v1), richer JSON aggregation (the chat-list query builds member arrays and read-state maps server-side in one round trip), and `LISTEN/NOTIFY` as a future option. |
| **SQLite (e.g. Litestream)** | Genuinely tempting at this scale and the cheapest option, but it forces single-writer/single-node architecture permanently and complicates the managed-hosting story. The $10/month for managed Postgres buys backups, PITR, and a scaling path. |

The **no-ORM** decision is deliberate: the interesting queries (chat list with
unread counts + last message + members in one statement; FTS; keyset windows)
are exactly the ones ORMs are worst at. Hand-written SQL with typed row
mappers (`snake_case` rows → `camelCase` DTOs) keeps every query visible and
explainable.

### IDs

- **Users/chats**: UUIDs (`gen_random_uuid()`) — no enumeration, safe to expose.
- **Messages**: `bigint` identity — ordering and range scans matter more than
  opacity here; message ids are only meaningful inside a chat you're a member
  of, and every access path checks membership.

---

## 5. Redis — real-time fanout

### What it does here

One job: **pub/sub fanout across server instances**. When instance A stores a
message, it resolves the recipient user ids and publishes one JSON event to
the `chat-events` channel; every instance receives it and delivers to whichever
of those users hold sockets on *that* instance. Presence changes, typing
indicators, read receipts, edits, and deletes ride the same bus.

Redis holds **no durable state** — if it vanishes, no data is lost; only
cross-instance real-time delivery pauses (clients recover via reconnect sync).

```
instance A: store message ──► resolve recipients ──► PUBLISH chat-events
                                                          │
                            ┌─────────────────────────────┤
                            ▼                             ▼
                instance A (subscriber)          instance B (subscriber)
                deliver to local sockets         deliver to local sockets
```

**Degraded mode built in**: if `REDIS_URL` is unset, the bus is an in-process
queue — bit-for-bit the same code path, correct for any single-instance
deployment (including local dev). This means Redis is an *enabler of
horizontal scaling*, not a hard dependency.

### Why Redis pub/sub (and not the alternatives)

| Alternative | Why not |
|---|---|
| **No bus + sticky sessions** | Sticky routing pins each user to one instance, but chat is cross-user: sender on instance A must reach recipient on instance B regardless of stickiness. A bus is unavoidable once there are two instances. |
| **Postgres `LISTEN/NOTIFY`** | The most credible alternative — one less service. Rejected for headroom, not capability: NOTIFY payloads cap at ~8 KB, every event loads the primary DB's connection machinery, and ephemeral chatter (typing indicators fire constantly) doesn't belong on the durability path. A legitimate revisit if trimming to the absolute minimum footprint. |
| **Kafka / NATS / RabbitMQ** | Durable logs, consumer groups, ordering guarantees — none needed. Events here are fire-and-forget hints; the source of truth is Postgres, and clients that miss events resync on reconnect. Running a broker cluster for a family chat is the definition of over-engineering. |
| **Managed push (Pusher/Ably/Firebase RTDB)** | Third-party services in the message path conflict with the privacy goal (and the E2EE roadmap makes relaying through opaque SaaS even less attractive). Cost also scales per-message. |

Hosted flavor: **Upstash** (serverless Redis, per-request pricing, free tier
covers this scale, plain `rediss://` URL — no VPC peering). Interchangeable
with GCP Memorystore / AWS ElastiCache at the cost of VPC wiring, or any Redis
anywhere.

---

## 6. Security & auth model

- **Invite-gated registration** — no valid code, no account; codes are
  single-use, optionally expiring, redeemed under `FOR UPDATE`.
- **Access tokens**: 15-minute HS256 JWTs (`jose`).
  **Refresh tokens**: 32-byte random values, stored **hashed** (SHA-256),
  30-day expiry, **rotated on every use** — a replayed refresh token dies
  immediately, and sessions are individually revocable.
- **Passwords**: scrypt (N=2¹⁵, r=8, p=1) with per-user salt and
  constant-time comparison; the hash string is parameter-self-describing so
  costs can be raised later without invalidating existing hashes.
- **Authorization is enforced in queries**, not just middleware: every message
  read/write joins against `chat_members`; edit/delete additionally require
  `sender_id = caller`.
- **WebSocket auth**: access token verified before the socket joins the hub
  (passed as a query param — acceptable over WSS for v1; one-time WS tickets
  are the documented hardening step).
- **Presence is contact-scoped, not broadcast to every user**: online/offline
  status only reaches users who share a chat with you (`contactIds()` in
  `services/chats.ts`) — invite-only doesn't mean everyone knows everyone.
  ADR-002 §10.
- **Login is enumeration-safe** (same error for unknown email / wrong
  password) and rate-limited.
- **Hard deletes** for user content (§3); server refuses to boot in
  production with the placeholder JWT secret.
- **E2EE (shipped, v1.2)**: new chats are end-to-end encrypted when all members
  have keys — per-user ECDH P-256 identity keys (private key escrowed only in
  password-wrapped form, PBKDF2 + AES-GCM, write-once), per-chat AES-256-GCM
  keys wrapped per member (ECIES-style), ciphertext-only on the wire and at
  rest. Exactly as predicted, the server design didn't change: ciphertext rides
  the existing `content` column with `content_type = application/x-e2ee`.
  Honest threat model and its v1 limits (no forward secrecy, TOFU keys, no
  PAKE): ADR-002 §7.

---

## 7. Deploying to GCP (primary target)

**Shape**: Cloud Run (container) + Cloud SQL Postgres + Upstash Redis.

Why this is the default: Cloud Run deploys a container to a public HTTPS+WSS
endpoint with zero network scaffolding — no VPC, load balancer, or security
groups to configure. That's the entire reason it beats AWS *for a solo
operator*; the application itself doesn't care.

Steps (one-time):

```sh
# 1. Build & push the image
gcloud auth configure-docker
docker build -t gcr.io/PROJECT/chat-server ./server
docker push gcr.io/PROJECT/chat-server

# 2. Cloud SQL (smallest tier), database + user
gcloud sql instances create chat-db --database-version=POSTGRES_16 \
  --tier=db-f1-micro --region=REGION --backup
gcloud sql databases create chat --instance=chat-db
gcloud sql users create chat --instance=chat-db --password=...

# 3. Redis: create an Upstash database (free tier) → copy its rediss:// URL
#    (Alternative: Memorystore, but that requires a VPC connector.)

# 4. Secrets
echo -n "STRONG_RANDOM_SECRET" | gcloud secrets create jwt-secret --data-file=-

# 5. Deploy
gcloud run deploy chat-server \
  --image gcr.io/PROJECT/chat-server \
  --region REGION --allow-unauthenticated \
  --min-instances 1 \
  --session-affinity \
  --timeout 3600 \
  --add-cloudsql-instances PROJECT:REGION:chat-db \
  --set-env-vars DATABASE_URL="postgres://chat:PW@/chat?host=/cloudsql/PROJECT:REGION:chat-db",REDIS_URL="rediss://...upstash.io:6379",CORS_ORIGIN="tauri://localhost" \
  --set-secrets JWT_SECRET=jwt-secret:latest
```

Flags that matter for WebSockets:

| Flag | Why |
|---|---|
| `--min-instances 1` | No cold starts mid-conversation; an idle instance keeps sockets alive |
| `--timeout 3600` | Cloud Run hard-closes requests (including WS) at the timeout — 1 h is the max. The client's auto-reconnect + `?since=` sync treats this as routine, so hourly reconnects are invisible to users |
| `--session-affinity` | Best-effort; harmless with the Redis bus either way |

Then build the client against it:
`VITE_API_URL=https://chat-server-xxxx.run.app npm run tauri build`.

Migrations run automatically at container boot. Cost at family scale:
Cloud Run ~$5–10, Cloud SQL ~$10, Upstash $0 → **~$15–20/month**.

---

## 8. Deploying to AWS (fully supported, slightly more wiring)

Nothing in the codebase is GCP-specific — the container needs `DATABASE_URL`,
`REDIS_URL`, `JWT_SECRET`, `PORT`, `CORS_ORIGIN` and nothing else. Two viable
shapes:

### Option A — App Runner (closest to Cloud Run)

```sh
# 1. Push the image to ECR
aws ecr create-repository --repository-name chat-server
docker build -t ACCOUNT.dkr.ecr.REGION.amazonaws.com/chat-server ./server
aws ecr get-login-password | docker login --username AWS --password-stdin ACCOUNT.dkr.ecr.REGION.amazonaws.com
docker push ACCOUNT.dkr.ecr.REGION.amazonaws.com/chat-server

# 2. RDS PostgreSQL (db.t4g.micro), public or VPC-connected
# 3. Redis: Upstash again (simplest — no VPC), or ElastiCache inside the VPC
# 4. Secret in AWS Secrets Manager / SSM Parameter Store
# 5. Create the App Runner service from the ECR image,
#    env vars as above, health check path /healthz
```

Caveat to verify at deploy time: App Runner's WebSocket support has historically
had rough edges and idle-timeout limits. The client tolerates any idle
disconnect (reconnect + sync), but if App Runner's behavior is unacceptable,
use Option B.

### Option B — ECS Fargate behind an ALB (the robust path)

The canonical AWS answer for long-lived WebSockets:

1. VPC with two public subnets (or default VPC to start).
2. **ALB** with an HTTPS listener (ACM certificate) → target group
   (`/healthz` health check, **idle timeout raised to 3600 s** — ALBs default
   to 60 s, which would churn WebSockets).
3. **ECS Fargate service** (0.25 vCPU / 0.5 GB is plenty) running the same
   image; secrets injected from Secrets Manager; `desiredCount: 1`, scale
   later.
4. **RDS Postgres** in the same VPC; **ElastiCache Redis** or Upstash.

More moving parts than Cloud Run — VPC, ALB, target groups, security groups,
certificate — which is precisely why GCP was chosen for the solo-operator
case, and why this section exists: the *application* is indifferent; only the
operator effort differs.

**Multi-instance note (either cloud)**: the moment you run 2+ instances, set
`REDIS_URL` — the Redis bus is what makes horizontal scaling a config change
instead of an architecture change.

### Portability summary

| Concern | GCP | AWS | Anywhere else |
|---|---|---|---|
| Compute | Cloud Run | App Runner / ECS Fargate | Any Docker host (Fly.io, Railway, a VPS with Caddy) |
| Postgres | Cloud SQL | RDS | Neon, Supabase, self-hosted |
| Redis | Upstash / Memorystore | Upstash / ElastiCache | Any Redis ≥ 6 |
| Secrets | Secret Manager | Secrets Manager / SSM | Env vars |
| The image | — identical everywhere — | | |

---

## 9. Scaling path

Current headroom and the order in which knobs get turned:

1. **Now (1 instance, no Redis needed)** — a single small instance handles
   thousands of idle WebSockets and family-scale write volume trivially.
2. **Vertical** — bigger Cloud Run instance / Fargate task; Postgres tier up.
   This alone covers "all my extended family and friends" by orders of
   magnitude.
3. **Horizontal** — set `REDIS_URL`, raise `max-instances`. The hub/bus design
   was built for this on day one; no code changes.
4. **Read pressure** — Postgres read replicas; the chat-list query is the
   heaviest and is replica-friendly.
5. **Beyond** (not designed yet, deliberately): message table partitioning by
   chat/time, presence in Redis TTL keys instead of broadcast, an SFU
   (LiveKit) for calls.

**Media/images (shipped, v1.3):** image sharing is done via a pluggable
`BlobStore` (local disk by default; S3/GCS is a drop-in). Images in encrypted
chats are themselves end-to-end encrypted with the chat key — the server stores
ciphertext blobs and metadata only. See ADR-002 §8. The one deploy caveat: on
Cloud Run's ephemeral disk, point `STORAGE_DIR` at a mounted volume or swap in
an object-store BlobStore.

Known single-writer ceiling: Postgres. At family-and-friends scale this is
irrelevant; at Discord scale you shard — and the fact that messages are
already keyed and paginated per-chat is what would make that sharding sane.

---

## 10. End-to-end flows (how the pieces cooperate)

**Send a message**

```
composer → optimistic render (pending, clientMsgId)
        → WS message.send
server  → membership check (SQL join)
        → INSERT … ON CONFLICT DO NOTHING   (idempotency)
        → bump sender's last_read
        → PUBLISH {recipients, message.new} to Redis
        → WS message.ack to sender ──► client swaps optimistic → canonical
every instance ← Redis ─► deliver message.new to recipients' local sockets
recipients' clients → append, unread badge, notification, sidebar preview
```

**Reconnect (network blip, laptop sleep, Cloud Run 1 h timeout)**

```
WS close → backoff+jitter → refresh access token if needed → reconnect
on open  → server sends ready (presence snapshot)
client   → refetch /chats → GET /chats/:id/messages?since=<last known id>
         → merge (dedupe by id; pending sends re-resolved by clientMsgId)
```

**Invite → account**

```
admin UI / CLI → POST /admin/invites → code sent privately (out of band)
new user → POST /auth/register {code, email, password, displayName}
server   → tx: SELECT invite FOR UPDATE → validate unused/unexpired
         → INSERT user → mark invite used → issue token pair
```

---

## 11. Verification culture

Every layer of the above is exercised automatically:

- `server`: strict `tsc`, unit tests (crypto/token invariants), and
  **`npm run smoke`** — a 106-check end-to-end test against a live server +
  Postgres + Redis covering invite lifecycle, token rotation and replay
  rejection, DM idempotency, real-time delivery between two sockets, duplicate
  suppression, membership enforcement, unread counts, typing, read receipts,
  search scoping, edit/delete authorization, hard-delete permanence,
  contact-scoped presence (a stranger with no shared chat must not see or
  trigger presence events), and the friends/mute lifecycle (symmetric add,
  duplicate rejection, duration-based mute with expiry, unmute).
- `app`: strict `vue-tsc` + production build, plus **`npm test`** (vitest) unit
  tests over the pure client logic (message content-type handling / previews).

The smoke test is the deployment gate: if it passes against a candidate
environment, the environment is wired correctly.
