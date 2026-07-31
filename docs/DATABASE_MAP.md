# Database Map — PostgreSQL & Redis

How the two datastores are wired up, what lives where, and how they relate. See also [ARCHITECTURE.md](ARCHITECTURE.md) for the broader system design, and [EMAIL_SETUP.md](EMAIL_SETUP.md) for the one piece of outbound-facing config (SMTP) that isn't a datastore concern but lives in the same `config.ts`.

## TL;DR

- **PostgreSQL** = the only system of record. Users, chats, messages, invites, tokens, E2EE keys, spaces, attachment metadata — all of it.
- **Redis** = ephemeral pub/sub fanout only, and it's optional. No caching, no sessions, no rate limiting, no presence storage in Redis.
- **ORM**: none. Raw SQL via the `pg` driver (node-postgres), hand-written parameterized queries.
- **Pattern**: Postgres persists → app publishes an event on Redis → every server instance fans it out to its own locally-connected WebSocket clients. If Redis is down or unset, this collapses to an in-process event bus and the app still works on a single instance.

```
instance A: write to Postgres → resolve recipients → PUBLISH chat-events (Redis)
                                                            │
                                ┌────────────────────────────┤
                                ▼                            ▼
                    instance A (subscriber)         instance B (subscriber)
                    deliver to local sockets         deliver to local sockets
```

---

## 1. PostgreSQL

### Library
- [`pg`](server/package.json:27) (node-postgres) `^8.16.0`. No ORM/query builder — every query is a hand-written SQL string with `$1, $2, ...` placeholders.

### Connection setup — [`server/src/db.ts`](server/src/db.ts)
```ts
export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
});

export function query<T>(text: string, params?: unknown[]) {
  return pool.query<T>(text, params as never);
}

export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
```
- Pooling comes from `pg.Pool` itself (no pgbouncer or external pooler), capped at 10 connections.
- Two access patterns everywhere else in the codebase: `query()` for single statements, `withTransaction()` for multi-statement transactions.
- Pool is closed gracefully on `SIGINT`/`SIGTERM` (`server/src/index.ts:20`, `await pool.end()`).

### Config
`server/src/config.ts:11` — single env var, a full connection URL:
```
DATABASE_URL=postgres://chat:chat@localhost:5432/chat
```
| Environment | Value |
|---|---|
| Local dev (`.env` / `.env.example`) | `postgres://chat:chat@localhost:5432/chat` — port **5432**, not remapped |
| Docker Compose (`full` profile) | `postgres://chat:chat@postgres:5432/chat` |
| Production | Cloud SQL via Unix socket: `postgres://chat:PW@/chat?host=/cloudsql/PROJECT:REGION:chat-db`, injected via Secret Manager |

> Note: the app's own HTTP/WS port is **8787** in local dev (chosen to dodge port 8080 clashes on Windows) — that's unrelated to the Postgres port, which stays standard 5432.

### Schema & migrations
Hand-rolled migration runner: [`server/src/migrate.ts`](server/src/migrate.ts), run automatically on server boot (`index.ts:9`) and via `npm run migrate`. Tracks applied files in a `schema_migrations` table; applies `server/migrations/*.sql` in filename order, each inside a transaction.

Extension: `pgcrypto` (for `gen_random_uuid()`), enabled in `001_init.sql`.

| Table | Key columns | Purpose |
|---|---|---|
| `schema_migrations` | `name` PK, `applied_at` | migration bookkeeping |
| `users` | `id` uuid PK, `email` (unique on `lower(email)`), `password_hash`, `display_name`, `is_admin`, `created_at` | accounts |
| `invites` | `code` PK, `created_by`/`used_by` → `users`, `grants_admin`, `expires_at`, `used_at` | invite-only registration gate |
| `chats` | `id` uuid PK, `is_group`, `title`, `dm_key` (unique), `created_by`, `is_encrypted`, `space_id` → `spaces` | DMs, groups, and space channels |
| `chat_members` | `(chat_id, user_id)` PK, `last_read_message_id`, `joined_at` | membership + read cursor |
| `messages` | `id` bigint identity PK, `chat_id`, `sender_id`, `client_msg_id`, `content`, `content_type`, `created_at`, `edited_at`, `attachment_id` → `attachments` | chat messages; unique `(chat_id, sender_id, client_msg_id)` for idempotent sends; GIN full-text index on `content` |
| `refresh_tokens` | `id` uuid PK, `user_id`, `token_hash` (unique), `expires_at`, `revoked_at` | auth session tokens (hashed) |
| `user_keys` | `user_id` PK, `public_key` jsonb, `wrapped_private_key` jsonb | E2EE identity keys |
| `chat_keys` | `(chat_id, user_id)` PK, `encrypted_key` jsonb | per-member wrapped chat key |
| `attachments` | `id` uuid PK, `chat_id`, `uploader_id`, `mime`, `byte_size`, `encrypted`, `storage_key` | attachment metadata only — blob bytes live in `server/src/lib/blobStore.ts` (local disk by default), not Postgres |
| `spaces` | `id` uuid PK, `name`, `owner_id` | guild/workspace-style grouping |
| `space_members` | `(space_id, user_id)` PK, `role` (`owner`/`admin`/`member`) | space membership + roles |
| `friendships` | `(user_id_a, user_id_b)` PK with `user_id_a < user_id_b`, `created_by` | mutual, instant friend relationship — one row per unordered pair, same "sorted pair" idiom as `chats.dm_key` |
| `mutes` | `(muter_id, muted_id)` PK, `expires_at` (null = indefinite) | directed, person-wide notification mute; lazily expired (`expires_at is null or expires_at > now()`), no cron sweep — see ADR-002 §10/§11 |

### Who queries it
All via `query()`/`withTransaction()` from `server/src/db.ts`:
- `services/messages.ts` — send/list/edit/delete, full-text search (`to_tsvector`/`plainto_tsquery`), read receipts
- `services/chats.ts` — chat list/detail, DM/group creation, membership checks
- `services/spaces.ts` — spaces/channels CRUD, roles
- `services/attachments.ts` — attachment metadata CRUD
- `services/friends.ts` — add/remove/list friends (symmetric sorted-pair queries), also joins `mutes` to fill in each friend's mute state in one round trip
- `services/mutes.ts` — mute/unmute/list mutes; the only place `mutes.expires_at` is written
- `services/auth.ts` — invite redemption (`select ... for update` row lock), registration, login, refresh-token lifecycle
- `routes/users.ts`, `routes/keys.ts`, `routes/admin.ts`, `plugins/auth.ts` — user lookups, admin ops, token verification
- `routes/health.ts` — `/healthz` does `select 1` as a liveness probe

---

## 2. Redis

### Library
- [`ioredis`](server/package.json:25) `^5.6.1`.

### What it's actually used for
**Pub/sub fanout, and nothing else.** No caching, no sessions, no rate limiting (rate limiting is in-memory via `@fastify/rate-limit`), no presence storage (presence is tracked in-process and only *broadcast* over Redis). It's **optional** — if `REDIS_URL` is unset, the server falls back to an in-process event bus with the identical event shape, so a single instance works with zero Redis dependency.

### Connection setup — [`server/src/ws/pubsub.ts`](server/src/ws/pubsub.ts)
```ts
const CHANNEL = "chat-events";

export async function startPubSub(onEvent: (event: BusEvent) => void) {
  if (!config.redisUrl) {
    // in-process fallback — no Redis
    publishImpl = (event) => queueMicrotask(() => onEvent(event));
    return async () => {};
  }

  const pub = new Redis(config.redisUrl);
  const sub = new Redis(config.redisUrl);
  sub.on("message", (_channel, raw) => onEvent(JSON.parse(raw)));
  await sub.subscribe(CHANNEL);
  publishImpl = (event) => { pub.publish(CHANNEL, JSON.stringify(event)); };
  return async () => { await Promise.allSettled([pub.quit(), sub.quit()]); };
}
```
- Two separate `ioredis` clients: one publisher, one subscriber (required — a subscribing connection can't issue other Redis commands).
- Single channel: `chat-events`. That's the only Redis "key" this app touches — no `SET`/`GET`/hashes/TTL keys exist anywhere in the codebase.
- Wired up in `server/src/index.ts:12`: `startPubSub((e) => hub.deliver(e.recipients, e.event))`.

### What flows through it
`BusEvent { recipients: string[] | "all"; event: ServerEvent }` (`server/src/events.ts`). Event types: `message.new`, `message.ack`, `message.updated`, `message.deleted`, `chat.created`, `chat.deleted`, `space.updated`, `space.removed`, `typing`, `read`, `presence`, `friend.added`, `friend.removed`, `mute.updated`, `mute.removed`, `pong`, `error`. Each instance deserializes and routes to its own locally-connected sockets via `hub.deliver()` (`server/src/ws/hub.ts`, an in-memory `Map<userId, Set<socket>>`).

Two events are recipient-scoped in ways worth calling out: `presence` only
goes to *contacts* (users who share a chat with the subject — see ADR-002
§10, `services/chats.ts`'s `contactIds()`), not `"all"`; and
`mute.updated`/`mute.removed` go only to the *muter's own* other
sessions/devices (multi-device sync), the same "recipients include the
actor" pattern `read` already uses.

### Config
`server/src/config.ts:12`, env var `REDIS_URL` (optional):
| Environment | Value |
|---|---|
| Local dev | unset by default; if enabled, `redis://127.0.0.1:6380` (host port remapped to 6380 to avoid clashing with other local Redis instances; container port stays 6379) |
| Docker Compose | `redis://redis:6379` |
| Production | Upstash (`rediss://`) recommended, or any Redis ≥ 6 (Memorystore, ElastiCache, etc.) |

---

## 3. ORM / query builder

**None — raw SQL only.**
- No Prisma, TypeORM, Sequelize, Drizzle, Knex, MikroORM, or similar in `server/package.json`.
- Migrations are custom (`server/src/migrate.ts`), not a framework like `node-pg-migrate` or Flyway.
- The Tauri desktop client (`app/src-tauri`) has zero DB dependencies — no `diesel`, `sqlx`, `sea-orm`. All persistence is server-side; the client only talks REST/WebSocket.

---

## 4. How Postgres and Redis relate

They don't share data — they cover two orthogonal concerns, connected only through the app's write path:

1. Every durable write (new message, edit, delete, read receipt, membership/space change) commits to **Postgres** first, inside a `services/*.ts` function.
2. On success, the same function calls `publish()` with a `BusEvent` describing the change and its recipients — e.g. `sendMessage()` in `services/messages.ts` inserts the row, then publishes `{ recipients: memberIds, event: { type: "message.new", message } }`.
3. **Redis** fans that event out over the `chat-events` channel to every server instance, each of which delivers only to its own locally-connected sockets — this is what lets the WebSocket layer scale horizontally without sticky sessions.
4. Redis holds **zero durable state**. If it vanishes, no data is lost — only cross-instance real-time delivery pauses. Reconnecting clients resync by re-querying Postgres (`listMessages` with `since=<lastSeenId>`), never from Redis.
5. Postgres `LISTEN/NOTIFY` was explicitly considered and rejected in favor of Redis pub/sub (payload size limits, and keeping high-frequency ephemeral chatter like typing indicators off the primary DB's connection machinery) — see `ARCHITECTURE.md`.

**In short: Postgres persists, Redis broadcasts.**

---

## 5. Environment variables at a glance

| Var | Purpose | Dev default | Docker Compose |
|---|---|---|---|
| `DATABASE_URL` | Postgres connection string | `postgres://chat:chat@localhost:5432/chat` | `postgres://chat:chat@postgres:5432/chat` |
| `REDIS_URL` | Redis connection string (optional) | unset → in-process bus | `redis://redis:6379` |
| `PORT` | App's own HTTP/WS port (unrelated to DB ports) | `8787` | `8080` |
| `JWT_SECRET` | Access-token signing secret | `dev-secret-change-me` | `local-dev-only-secret` |

All env parsing is centralized in `server/src/config.ts` — every other module imports `config` from there rather than reading `process.env` directly.
