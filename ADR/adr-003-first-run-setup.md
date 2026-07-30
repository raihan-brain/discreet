# ADR-003 — First-Run Setup & Admin Scope

**Status:** Accepted (implemented)
**Date:** 2026-07-30
**Amends:** [adr-002-v1-implementation-amendments.md](adr-002-v1-implementation-amendments.md) §2 (`users.is_admin`, `invites.grants_admin`)

## Context

A freshly migrated database has no accounts, and every path to creating one
assumed an account already existed:

- `POST /auth/register` requires an invite code.
- `POST /admin/invites` requires an authenticated admin (`requireAdmin`).
- The only break in the cycle was `npm run invite -- --admin`
  (`scripts/create-invite.ts`), which talks straight to Postgres.

That CLI is fine on a laptop with the repo checked out. It is a bad primary
path for the actual deployment target: on Cloud Run there is no shell next to
the database, the operator would need `DATABASE_URL` and a Node checkout just
to create their own account, and nothing in the UI hints that any of this is
required — a fresh instance simply presents a sign-in form that can never
succeed.

## Decision

### 1. An in-app first-run claim flow

Two public routes in `routes/auth.ts`, backed by `services/setup.ts`:

- `GET /auth/setup-status` → `{ needsSetup, tokenRequired? }`
- `POST /auth/setup` → creates the sole admin, returns the same
  `{ user, accessToken, refreshToken }` shape as `/auth/register` so the
  client signs straight in.

Both are gated on one condition — *are there zero rows in `users`* — so the
flow **self-disables permanently** the moment the first account exists. No
feature flag to remember to turn off, no migration state to track.

`SetupView.vue` at `/setup` renders the form; `LoginView.vue` checks
`setup-status` on mount and surfaces a "Set up this server" call to action when
the instance is unclaimed. The check lives in the view rather than
`router.beforeEach` deliberately: a guard would make **every** navigation await
a network round-trip to answer a question that matters exactly once.

### 2. `SETUP_TOKEN` guards the flow in production

An unauthenticated "become admin" route on a public URL is claimable by whoever
finds it first. `config.setupToken` (`SETUP_TOKEN`) is compared against a value
the operator types into the setup form:

- **Production, token set** — required, constant-time compared.
- **Production, token unset** — `503`, naming the variable. **Fails closed.** A
  missing environment variable is an operator error, never an invitation.
- **Dev, token unset** — allowed. An empty `users` table on `localhost` is
  guard enough, and the local loop stays one command.

Compared via SHA-256 digests fed to `timingSafeEqual`, which throws on unequal
lengths — hashing first makes the comparison fixed-width so it can't leak the
token's length.

### 3. Concurrency: an advisory lock, not `SELECT … FOR UPDATE`

Invite redemption serializes concurrent claims by locking the invite row
(ADR-002 §2). Setup has no row to lock — the defining condition is that the
table is *empty*. So `createFirstAdmin` takes
`pg_advisory_xact_lock(0x53455455)` as the first statement in its transaction
and re-checks emptiness **inside** the lock. Without it, two simultaneous
requests both observe an empty table and both insert an admin.

The status returned by `GET /auth/setup-status` is therefore advisory only —
it drives UI, never authorization. The check that counts is the one under the
lock.

### 4. Admin is the first-run account only

`grantsAdmin` is removed from `createInviteSchema` and hardcoded `false` at
both call sites in `routes/admin.ts`. zod strips unknown keys, so an older
client still sending the field is ignored rather than rejected.

The `invites.grants_admin` column, its DTO field, and the "· admin" badge in
`InviteModal.vue` all stay. Re-enabling admin invites later is adding one
schema field back — not a migration.

`npm run invite -- --admin` keeps working. It is now explicitly the **recovery
path** (sole admin's account lost) rather than the bootstrap path, and it is
the only remaining way to mint an admin invite — which is acceptable precisely
because it requires database access, i.e. the person doing it already
controls the instance.

### 5. A CLI equivalent of the setup page

`npm run setup-admin` (`scripts/setup-admin.ts`) does what the setup page does,
prompting for the password with terminal echo off so it never reaches shell
history or a process listing. It calls `insertFirstAdmin` — the same
advisory-lock-and-recheck core, minus the `SETUP_TOKEN` gate. Skipping the
token there is not a hole: the token exists to stop a stranger claiming a
public URL, and running the CLI requires `DATABASE_URL`, so the operator
already controls the instance outright. Same reasoning as `--admin` on
`create-invite.ts`.

The account it creates has no E2EE keypair, which is fine — `ensureUserKeys`
enrolls one on first browser login, exactly as it does for an account created
through the page.

## Alternatives rejected

**Leave it CLI-only.** Rejected: the deployment target has no convenient shell,
and the failure mode for a non-technical operator is a sign-in page that
silently cannot work.

**Open until claimed (no token).** Rejected: between `deploy` and the
operator's first visit there is a window in which anyone who finds the URL —
a scanner, a crawler following a DNS record — becomes admin of a private
family chat. The window is small and the consequence is total.

**`ADMIN_EMAIL` allowlist instead of a token.** Rejected: it authenticates a
*claim* about identity, not possession of a secret. Anyone who knows the
operator's email address (i.e. anyone who has been emailed by them) could
claim the instance. It also can't be rotated after a failed setup attempt the
way a token can.

**Seed an admin at boot from `ADMIN_EMAIL` + `ADMIN_PASSWORD`.** Rejected: it
puts a real, long-lived account password in the environment permanently, where
`SETUP_TOKEN` stops mattering the moment setup completes. It also has no good
answer for what to do when the env password changes but the account exists.

**A time-boxed setup window (first N minutes after boot).** Rejected: fiddly,
and it fails in exactly the wrong direction — a container restart on Cloud Run
would silently reopen the window.

## Consequences

- The bootstrap story is now: deploy → open the app → set up. The CLI is
  documented as recovery.
- `SETUP_TOKEN` is one more production environment variable, alongside
  `JWT_SECRET`. It becomes inert after setup and can be dropped.
- No schema change. `001_init.sql` already had everything needed.
- The positive setup path can't be asserted by `npm run smoke` without
  truncating `users`; it's covered by `test/setup.test.ts`, with smoke
  asserting the route is inert on a populated database.
