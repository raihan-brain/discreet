# Private Chat App — Architecture Decisions

**Status:** Decisions locked in, ready for scaffolding
**Last updated:** 2026-07-14

## Overview

A private, invite-only chat application for family and friends. Registration is closed by default — access is granted only via invite codes sent privately by the admin (you). Built as a cross-platform desktop app, with v1 scoped to text chat and designed to scale into a full-featured chat product (media sharing, voice/video, E2E encryption) later.

## Finalized Tech Stack

| Layer | Choice |
|---|---|
| Desktop client | Tauri + Vue 3 (Composition API) + TypeScript |
| Backend | Node.js + TypeScript (Fastify + `ws` or Socket.io) |
| Database | PostgreSQL (Cloud SQL) |
| Real-time fanout | Redis (Upstash — serverless, no VPC peering needed) |
| Hosting | GCP Cloud Run |
| Auth | Custom JWT-based, invite-gated signup |

## Why This Stack

- **Node/TS backend**: one language across frontend and backend, faster solo iteration, large chat-library ecosystem.
- **Custom backend over Firebase/Firestore**: Firestore's per-document read pricing scales poorly for group chat (every message fans out to a read per member), and migrating off it later is a full rewrite. A Postgres + WebSocket + Redis pub/sub setup scales horizontally without a redesign, and mirrors how Slack/Discord-style apps are built.
- **GCP over AWS**: Cloud Run deploys straight from a container with far less networking setup than AWS ECS Fargate (no VPC/ALB/security groups to configure). Cloud SQL and Upstash Redis are both low-friction to wire in. Simpler to run solo.
- **Tauri over Electron**: lighter weight, more native, and the Rust core gives a natural place for future local secure storage / crypto work.
- **Vue 3 over React/Angular**: lightweight and flexible, similar mental model to React without Angular's steeper structure/learning curve.

## Architecture Diagram

```
┌───────────────────────────────────────────┐
│              GCP (Cloud Run)                │
│  ┌─────────────────────────────────────┐  │
│  │  API + WebSocket server               │  │  ← auth, REST endpoints,
│  │  (Node.js + TypeScript)               │  │    real-time message push
│  └─────────────────────────────────────┘  │
│  ┌─────────────────────────────────────┐  │
│  │  PostgreSQL (Cloud SQL)               │  │  ← users, chats, messages,
│  │                                        │  │    invites
│  └─────────────────────────────────────┘  │
│  ┌─────────────────────────────────────┐  │
│  │  Redis (Upstash)                      │  │  ← pub/sub for broadcasting
│  │                                        │  │    across server instances,
│  │                                        │  │    presence/online status
│  └─────────────────────────────────────┘  │
└───────────────────────────────────────────┘
              ▲
              │ WSS + HTTPS
              ▼
┌───────────────────────────────────────────┐
│            Tauri Desktop App                │
│   Vue 3 + TypeScript frontend                │
│   Rust core (window mgmt, secure storage)     │
└───────────────────────────────────────────┘
```

## Data Model (v1)

- **users** — id, email, password_hash, display_name, created_at
- **invites** — code, created_by, used_by, status, created_at
- **chats** — id, is_group, created_at
- **chat_members** — chat_id, user_id, joined_at
- **messages** — id, chat_id, sender_id, content, created_at

## Invite Flow

1. Admin generates an invite code (short admin script or manual DB insert into `invites`).
2. Code is sent privately (WhatsApp, SMS, etc.) to the intended person.
3. On first launch, the app prompts for the invite code + email/password.
4. Backend validates the code is unused and valid, creates the account, marks the code used.
5. Public registration stays closed — no valid code, no account.

## Estimated Hosting Cost

At family-and-friends scale (low volume):
- Cloud Run: ~$5–10/month (kept warm with `min-instances: 1` to avoid WebSocket cold-start disconnects)
- Cloud SQL (smallest tier): ~$10/month
- Upstash Redis: likely covered by free tier

**Total: ~$15–20/month**, scaling up cleanly (bigger instances/replicas) as usage grows.

## Future Roadmap (post-v1)

- **Phase 2**: media/file sharing (object storage via GCS bucket)
- **Phase 3**: voice/video calls (WebRTC + SFU, e.g. LiveKit)
- **Phase 4**: end-to-end encryption (client-side crypto; server relays ciphertext only — Postgres/Redis payload-agnostic, no redesign needed)

## Next Step (not yet done)

Scaffold the actual project:
- Tauri app shell with Vue 3 + TS, basic chat UI (login/invite screen, message list, input)
- Node/TS backend — Fastify REST API + WebSocket server, invite validation, JWT auth
- Postgres schema as a migration file
- Dockerfile for the backend, ready for Cloud Run
- README with local setup/run instructions
