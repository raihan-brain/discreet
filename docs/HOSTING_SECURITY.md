# Hosting security — self-managed VPS deployment

Security checklist specific to running this app on a **self-managed VPS**
(root SSH access, no control panel) — as opposed to a managed platform like
Cloud Run/App Runner, which handles most of this for you. See
[ARCHITECTURE.md §6](ARCHITECTURE.md) for the application-level security
model (auth tokens, password hashing, E2EE) — this doc is about securing the
*box itself*, which only matters on the self-managed path.

## Context: the VPS in question

Namecheap VPS, "Quasar" tier, **User-Responsible** management (no cPanel/
Webuzo), AlmaLinux. "User-Responsible" means Namecheap provisions the box
and gives **full root SSH access** — nothing beyond that is managed for you,
so everything below is on us (Claude driving the setup over SSH from the
user's machine, at the user's direction).

## Initial access

- Namecheap emails root credentials (or lets you upload an SSH public key
  at provisioning time — prefer that over a mailed password if offered).
- First SSH in is with `root@<vps-ip>`. Everything in the next section
  happens in that first session, before the app is ever deployed.

## Hardening checklist (do this before deploying anything)

1. **Create a non-root sudo user** and stop using `root` for day-to-day
   access.
2. **Switch to SSH key auth** — generate/use an SSH keypair, add the public
   key to `~/.ssh/authorized_keys` for the new user.
3. **Disable root SSH login** (`PermitRootLogin no` in
   `/etc/ssh/sshd_config`) and **disable password auth entirely**
   (`PasswordAuthentication no`) once key auth is confirmed working —
   confirm the key login works in a *second* terminal before closing the
   first, so a config mistake can't lock us out.
4. **Basic firewall** (`firewalld` on AlmaLinux, or `ufw` if switching to
   Ubuntu/Debian instead) — only open what's needed:
   - 22 (or a custom SSH port, if changed)
   - 80 and 443 (Caddy — HTTP redirects to HTTPS, HTTPS serves the app)
   - Nothing else. **Postgres (5432) and Redis (6379/6380) must never be
     exposed externally** — they should only be reachable inside the
     Docker Compose network, the same way `docker-compose.yml` already
     isolates them for local dev.
5. **Keep the OS patched** — `dnf-automatic` (AlmaLinux) or
   `unattended-upgrades` (Debian/Ubuntu) for security updates at minimum.
6. **fail2ban** (or equivalent) on SSH — cheap insurance against
   credential-stuffing/brute-force scans, which hit any box with a public
   IP within hours of going live regardless of what's actually running on
   it.

## App-deployment-specific notes

- **TLS is non-negotiable** — Caddy in front of the app, automatic
  Let's Encrypt certs. Never serve the real app over plain HTTP; access/
  refresh tokens and (for non-E2EE content) plaintext messages would be
  sniffable on the wire otherwise.
- **`CORS_ORIGIN` must be locked to the real production origin** before
  going live — the local-dev default (`http://localhost:5173,tauri://
  localhost`) is obviously wrong in production; see `server/src/config.ts`.
- **Secrets live in a `.env` file readable only by the deploying user**
  (`chmod 600`), never in shell history, never committed. This covers
  `JWT_SECRET`, `DATABASE_URL` (has the DB password embedded),
  `SMTP_PASS` — see [EMAIL_SETUP.md](EMAIL_SETUP.md) for the SMTP secret
  specifically. Production also must not use the placeholder
  `JWT_SECRET=dev-secret-change-me` — the server already refuses to boot
  with it when `NODE_ENV=production` (`config.ts`), so this fails loudly
  rather than silently.
- **No managed automated backups on a VPS** (unlike Cloud SQL on the
  Cloud Run path) — set up a `pg_dump` cron job against the Postgres
  container and ship the dumps somewhere off-box (even just periodic
  `scp`/`rsync` to another machine is better than nothing). Not yet
  automated anywhere in this repo — a TODO for whoever does the VPS
  deploy.
- **Attachment blobs live on local disk** (`STORAGE_DIR`, default
  `data/attachments`) with this deployment shape — back that up alongside
  the database, or the images referenced by messages will 404 after a
  restore even though the message rows came back.

## Where this diverges from the documented cloud path

Cloud Run ([ARCHITECTURE.md §7](ARCHITECTURE.md)) gets you managed TLS,
managed DB backups, and no OS to patch, for roughly the same monthly cost
as this VPS tier. The VPS path is a deliberate choice to own the ops work
directly; this doc exists so that ownership is a checklist, not tribal
knowledge.
