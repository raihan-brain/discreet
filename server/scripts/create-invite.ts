// Invite generator — runs directly against the DB, so it works before any
// admin account exists. The normal first-run path is now the in-app setup page
// (services/setup.ts); this stays as the recovery path for when the sole admin
// account is lost, and is the only remaining way to mint an admin invite —
// POST /admin/invites always sets grants_admin false. See ADR-003.
//   npm run invite                       plain invite
//   npm run invite -- --admin            invite that grants admin (recovery)
//   npm run invite -- --expires-hours=48 invite valid for 48h
import { pool } from "../src/db.js";
import { generateInviteCode } from "../src/routes/admin.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const grantsAdmin = args.includes("--admin");
  const expiresArg = args.find((a) => a.startsWith("--expires-hours="));
  const expiresInHours = expiresArg ? Number(expiresArg.split("=")[1]) : null;
  if (expiresArg && (!Number.isInteger(expiresInHours) || expiresInHours! <= 0)) {
    throw new Error("--expires-hours must be a positive integer");
  }

  const code = generateInviteCode();
  await pool.query(
    `insert into invites (code, grants_admin, expires_at)
     values ($1, $2,
             case when $3::int is null then null
                  else now() + make_interval(hours => $3::int) end)`,
    [code, grantsAdmin, expiresInHours],
  );

  console.log(`invite code: ${code}`);
  if (grantsAdmin) console.log("grants admin: yes");
  if (expiresInHours) console.log(`expires in: ${expiresInHours}h`);
}

main()
  .then(() => pool.end())
  .catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
