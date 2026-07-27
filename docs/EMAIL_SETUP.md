# Email setup

How outbound email (invite verification + invite delivery) is wired up, and
how to change or replace the SMTP client later.

## Architecture

All outbound mail goes through one interface, `Emailer`, in
[`server/src/lib/email.ts`](../server/src/lib/email.ts):

```ts
export interface Emailer {
  send(msg: { to: string; subject: string; text: string; html?: string }): Promise<void>;
}
```

Two implementations exist today:

- **`LogEmailer`** — writes the message (including any link) to the server
  log instead of sending it. Active whenever `SMTP_HOST` is unset. This is
  what makes the whole invite flow (including clicking the verification
  link) testable locally with zero mail-server setup.
- **`SmtpEmailer`** — wraps `nodemailer`'s SMTP transport. Active whenever
  `SMTP_HOST` is set. `nodemailer` is imported lazily inside `getTransport()`
  so the module (and `LogEmailer` path) works even without the package
  installed.

`createEmailer()` picks between the two once, at module load, based on
`config.email.smtp` (see below), and the result is exported as the singleton
`emailer` that the rest of the server imports.

**To swap the SMTP client for something else** (e.g. a provider's HTTP API
like SES, Postmark, Resend, instead of SMTP): write a new class implementing
`Emailer`, and change what `createEmailer()` returns. Nothing outside
`email.ts` needs to change — callers only ever see `emailer.send(...)`.

## Configuration surface

All of it is environment variables, read in
[`server/src/config.ts`](../server/src/config.ts) into `config.email` and
`config.appUrl`:

| Env var | Required for real SMTP | Meaning |
|---|---|---|
| `SMTP_HOST` | yes (this is the on/off switch) | SMTP server hostname. Unset ⇒ `LogEmailer` is used and nothing below matters. |
| `SMTP_PORT` | no (default `587`) | `465` = implicit TLS, `587`/`25` = STARTTLS. |
| `SMTP_SECURE` | no | `true`/`false`. Defaults to `true` only if `SMTP_PORT=465`, else `false`. |
| `SMTP_USER` | usually | SMTP auth username. |
| `SMTP_PASS` | usually | SMTP auth password / API key. |
| `EMAIL_FROM` | no (default `Chat <no-reply@localhost>`) | The `From:` header. **Must be a sender your SMTP provider will actually deliver for** — see gotchas below. |
| `APP_URL` | no (default `http://localhost:5173`) | Origin used to build the links inside emails (verification + invite links). Must point at wherever users actually open the app, or the emailed links won't resolve. |
| `INVITE_VERIFY_TTL_HOURS` | no (default `12`) | How long an emailed verification link stays valid. |
| `PASSWORD_RESET_TTL_MINUTES` | no (default `60`) | How long an emailed password-reset link stays valid. |

Local dev values live in `server/.env` (gitignored, not committed — see
`server/.env.example` for the template with all fields commented out).

### Currently configured (this dev machine)

As of this writing, local dev is wired to **Brevo** (formerly Sendinblue),
free tier:

```
SMTP_HOST=smtp-relay.brevo.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=<brevo SMTP login, looks like xxxxx@smtp-brevo.com>
SMTP_PASS=<brevo SMTP key, starts with "xsmtpsib-">
EMAIL_FROM=Chat <pcie1365@gmail.com>
```

The SMTP key and login live only in `server/.env` on this machine (not
committed). To rotate them: Brevo dashboard → **SMTP & API → SMTP tab →
Generate a new SMTP key**, then update `server/.env` and restart the backend
(`tsx watch` does not reload `.env` on its own — the whole process needs
restarting after an env change).

## Where emails are actually sent from

Two of the three send sites live in
[`server/src/services/invites.ts`](../server/src/services/invites.ts):

1. **`sendVerificationEmail`** — sent by `createEmailInvite` (admin invites
   someone by email) and by `resendVerification` (admin clicks "Resend" on a
   pending invite). Subject: *"Confirm your email to join Chat"*. Body links
   to `${APP_URL}/#/verify-invite?token=...`.
2. **`sendInviteEmail`** — sent by `verifyInviteEmail` once the recipient
   clicks that link and the address is confirmed. Subject: *"Your Chat
   invite is ready"*. Body contains the actual invite code plus a prefilled
   `${APP_URL}/#/login?code=...&email=...` link.

The third lives in
[`server/src/services/auth.ts`](../server/src/services/auth.ts):

3. **`requestPasswordReset`** — sent when `POST /auth/forgot-password` is
   called for an address that has an account (silent no-op otherwise — see
   the enumeration-safety gotcha below). Subject: *"Reset your Chat
   password"*. Body links to `${APP_URL}/#/reset-password?token=...`.
   `POST /auth/reset-password` consumes the token, sets the new password,
   and revokes every existing refresh token for that user — a reset kicks
   out any other signed-in session, on the assumption that a reset was
   triggered because a session or password was compromised.

All three verification/reset links are **single-use**: a second visit to
the same token is rejected with a 400, not silently replayed. Worth knowing
if this ever needs relaxing again — corporate email security scanners
(Microsoft Defender for Office 365, Proofpoint, etc.) commonly auto-visit
links inside inbound email to scan for phishing, which can burn a strictly
single-use token before the human recipient ever clicks it. If verification
or reset failures start showing up for real users who swear they only
clicked once, that's the likely cause. For the invite-verification link the
fix would be making that endpoint idempotent again (as it originally was);
for the password-reset link, prefer shortening `PASSWORD_RESET_TTL_MINUTES`
and telling the user to request a fresh one, since silently replaying a
password-reset token is a much larger security tradeoff than replaying an
email-ownership check.

**Enumeration safety**: `POST /auth/forgot-password` always returns `200`
regardless of whether the address has an account — the response must never
be usable to test which emails are registered. This mirrors `POST
/auth/login`'s identical error for "unknown email" vs. "wrong password" for
the same reason.

Both are plain-text only (`text`, no `html`) today — the `Emailer` interface
supports `html` if that's ever wanted, `SmtpEmailer` already passes it
through to `nodemailer`, `sendVerificationEmail`/`sendInviteEmail` just
don't set it.

## Swapping providers: gotchas hit in practice

These aren't specific to Brevo — most transactional-email providers behave
similarly, so worth knowing before the next provider swap:

- **SMTP auth succeeding ≠ delivery succeeding.** `nodemailer`'s `sendMail`
  can resolve without throwing even when the provider silently drops the
  message afterward (e.g. unverified sender). A `200`/`201` from
  `POST /admin/invites` only means the server accepted the request and the
  SMTP transaction didn't error — check the provider's own activity/logs
  dashboard to confirm actual delivery, don't just trust the API response.
- **New accounts often block sends from unrecognized IPs.** Hit this with
  Brevo: `Invalid login: 525 5.7.1 Unauthorized IP address`. Shows up as a
  clean `EAUTH` error in the server log (`req.log.error(err)` in the
  Fastify error handler, `server/src/app.ts`). Fix is on the provider's
  dashboard (Brevo: **Settings → Security → Authorized IPs**, or a
  "new device" confirmation email they send automatically) — nothing to
  change in this codebase.
- **`EMAIL_FROM` must be a sender the provider has verified**, not an
  arbitrary address. Placeholder domains like `no-reply@example.com` are
  especially likely to get silently swallowed (`example.com` is a reserved,
  non-routable domain with zero mail reputation). Verify a real sender in
  the provider's dashboard (Brevo: **Settings → Senders, Domains &
  Dedicated IPs → Senders**) and point `EMAIL_FROM` at that address.
- **Failed sends currently surface as a bare `500`.** Neither
  `sendVerificationEmail`/`sendInviteEmail` nor the `/admin/invites` route
  catch `emailer.send()` failures — an SMTP error propagates up to Fastify's
  default handler (`server/src/app.ts:43`), which logs it server-side and
  returns `{ error: "internal error" }` with no detail to the client. The
  real cause is always in the server log (search for `SMTP` or the
  `reqId` of the failed request), not in the browser console. Worth wrapping
  those two call sites in a try/catch that returns a clearer client-facing
  error, if this becomes a recurring pain point.

## Docker / production deployment

`docker-compose.yml`'s `server` service (the `--profile full` containerized
path) currently does **not** pass any `EMAIL_FROM`/`SMTP_*` env vars through
— only `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `NODE_ENV`, `PORT`. Add
them to that service block (or a `.env` file Compose reads) if the
containerized profile needs real email too.

For the actual Cloud Run deploy path (per the README), these would be set as
Cloud Run environment variables / Secret Manager entries alongside
`DATABASE_URL`, `REDIS_URL`, and `JWT_SECRET` — `SMTP_PASS` in particular
should go through Secret Manager, not a plain env var, since it's a live
credential.
