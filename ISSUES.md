# E2E test sweep — 2026-07-26

Full local build + end-to-end pass on Windows (Node 24, Docker Desktop, no Rust
toolchain available). Scope and results below; open items are tracked here to
fix later.

## What was run

1. `npm install` + `npm run typecheck` + `npm run build` + `npm test` in both
   `server/` and `app/`.
2. `server/npm run smoke` — 83 API-level checks (auth, invites, DMs, groups,
   WS delivery/dedupe, read receipts, search, edit/delete, E2EE, encrypted
   image attachments, spaces/channels/roles). **All 83 passed.**
3. A from-scratch Playwright sweep driving the real browser UI (three
   simulated users — an admin and two invitees) end-to-end, because a past
   incident showed the API-level smoke test can pass while the browser UI is
   broken (CORS misconfig once silently broke delete/edit/E2EE-key-upload
   client-side). Covered: registration by code and by emailed
   verification link, admin/non-admin invite-panel gating, DM creation with
   automatic E2EE negotiation, real-time WS message delivery, typing
   indicators, read receipts ("Seen"), message edit/delete with author-only
   enforcement, full-text search + jump-to-message, encrypted image
   attachments, group chats, spaces (auto `#general`, member add, role
   promotion, channel creation with existing-member auto-join, real-time
   channel messaging, member removal revoking access, cascade delete), and
   logout/login with E2EE key-escrow persistence. **All 28 checks passed**
   after the test script itself was fixed (see "Not real bugs" below).

Not covered: the Tauri desktop shell (`tauri dev`/`tauri build`) — this
machine has no Rust/cargo toolchain, so only the browser build was
exercised; OS-level desktop notifications (untestable in a scripted browser
context); refresh-token rotation timing (exercised at the API level by the
smoke test, not re-driven through the UI).

## Open issues

### 1. ~~`npm run typecheck` / `npm run build` fail in `server/`~~ — FIXED 2026-07-31

```
test/invites.test.ts(214,16): error TS2322: Type 'Date' is not assignable to type 'null | undefined'.
test/invites.test.ts(214,37): error TS2322: Type 'string' is not assignable to type 'null | undefined'.
test/invites.test.ts(215,25): error TS2322: Type 'null' is not assignable to type 'string | undefined'.
test/invites.test.ts(216,39): error TS2322: Type 'Date' is not assignable to type 'null | undefined'.
```

Cause: `INVITE_ROW` (`server/test/invites.test.ts:44`) has no type annotation,
so TS infers literal types for its `null` fields (`used_at`, `verified_at`,
`used_by_name` end up typed as exactly `null`, not `Date | null` / `string |
null`). The `cases` table at line 211+ builds `Partial<typeof base>` overrides
that assign real `Date`/`string` values to those fields, which the inferred
literal type rejects.

Impact: doesn't affect `npm run dev` (tsx transpiles without type-checking)
or `npm test` (vitest, same) — both work fine, and this is why the bug
wasn't caught by CI-equivalent local checks until this sweep. It does break
`npm run build` (used for the production Docker image / Cloud Run deploy)
and `npm run typecheck`.

Fix applied: `InviteRow` is now exported from `server/src/services/invites.ts`
and `INVITE_ROW` in the test is annotated with it (`const INVITE_ROW:
InviteRow = { … }`) via a type-only import — reusing the production interface
rather than restating the column types, so the fixture stays honest if the
invite columns change. The `import type` is erased at compile time, so it does
not evaluate the module ahead of the file's `vi.mock` calls. `npm run
typecheck`, `npm run build`, and `npm test` (80/80) all pass in `server/`.

### 2. Minor: duplicate accessible name "Sign in" on the login screen (cosmetic/testability)

`app/src/views/LoginView.vue` has two buttons both accessibly named "Sign in"
when in login mode: the "Sign in / Join with invite" mode-toggle tab, and the
submit button (`{{ mode === "login" ? "Sign in" : "Create account" }}`).
Visually distinct (outlined tab vs. filled primary button) so not a problem
for sighted users, but screen readers / automation can't disambiguate by
accessible name alone. Low priority — worth a `type="submit"` distinguishing
label or `aria-label` if this ever comes up in an accessibility pass.

## Not real bugs (test-script artifacts along the way, noted for posterity)

Several failures during earlier iterations of the Playwright sweep were bugs
in the *test script*, not the app — recorded here so the same false alarms
aren't re-investigated:
- Wrong expected placeholder text ("Select a chat or start one." vs. the
  actual "Select a chat or start a new one.").
- Ambiguous locators matching text behind an open modal (e.g. a DM's chat
  header showing a member's name while the "new chat" modal, listing the
  same name, was open on top of it) — needed scoping to the modal container.
- Clicking `textarea` by `.last()` when editing a message actually grabbed
  the message composer (later in the DOM) instead of the inline edit box.
- Attempting to delete a message from the non-author's browser context —
  correctly not possible; the app's author-only enforcement is intentional
  (also covered by `npm run smoke`).
- The client throttles typing pings to 1 per 2s per chat; a script step
  right after a message send got silently throttled because it landed
  inside that window.
- Stale test data across repeated runs (same display names from a prior
  run) created duplicate-match ambiguity; fixed by truncating the dev DB
  between runs, not an app issue.
