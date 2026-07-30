import { createHash, timingSafeEqual } from "node:crypto";
import { withTransaction, query } from "../db.js";
import { config } from "../config.js";
import { ApiError } from "../lib/errors.js";
import { hashPassword } from "../lib/passwords.js";
import { toUserDto, type UserDto, type UserRow } from "../types.js";

/**
 * First-run setup: claims an instance that has no accounts yet by creating its
 * sole admin. Breaks the bootstrap cycle — registering needs an invite, and
 * minting an invite needs an admin, so a fresh database has no way in without
 * either this or shell access to the DB (scripts/create-invite.ts).
 *
 * Self-disabling: every check below is "are there zero users", so the route
 * becomes permanently inert the instant the first account exists.
 */

// Arbitrary constant, namespaced to this one operation ('SETU' as an int32).
// An empty table has no row to SELECT ... FOR UPDATE, so this advisory lock is
// what serializes two concurrent claims — without it both transactions see an
// empty table and both insert an admin.
const SETUP_LOCK_KEY = 0x53455455;

export interface SetupStatus {
  needsSetup: boolean;
  /** Only meaningful while needsSetup — omitted once setup is complete. */
  tokenRequired?: boolean;
}

export async function getSetupStatus(): Promise<SetupStatus> {
  const res = await query("select 1 from users limit 1");
  if (res.rowCount) return { needsSetup: false };
  // Don't reveal whether a token is configured once setup is done — while it
  // still matters the client has to know, to render the field.
  return { needsSetup: true, tokenRequired: config.isProd || config.setupToken !== undefined };
}

/**
 * Constant-time compare of two secrets of unequal length. timingSafeEqual
 * throws on a length mismatch (which would itself leak length), so both sides
 * are hashed to a fixed 32 bytes first.
 */
function secretsMatch(a: string, b: string): boolean {
  return timingSafeEqual(
    createHash("sha256").update(a).digest(),
    createHash("sha256").update(b).digest(),
  );
}

function assertTokenOk(presented: string | undefined): void {
  if (config.setupToken === undefined) {
    // Fail closed: an internet-reachable instance must never be claimable by
    // whoever finds it first. Dev (no SETUP_TOKEN, not prod) falls through.
    if (config.isProd) {
      throw new ApiError(503, "SETUP_TOKEN must be set on the server to complete first-run setup");
    }
    return;
  }
  if (!presented || !secretsMatch(presented, config.setupToken)) {
    throw new ApiError(401, "invalid setup token");
  }
}

/**
 * The claim itself, without the SETUP_TOKEN gate. Exported for
 * scripts/setup-admin.ts: the token exists to stop a stranger claiming a
 * public URL, and anyone running the CLI already holds DATABASE_URL — i.e.
 * they control the instance outright, same reasoning as the --admin flag on
 * scripts/create-invite.ts. Over HTTP, always go through createFirstAdmin.
 */
export async function insertFirstAdmin(input: {
  email: string;
  password: string;
  displayName: string;
}): Promise<UserDto> {
  const passwordHash = await hashPassword(input.password);

  return withTransaction(async (client) => {
    await client.query("select pg_advisory_xact_lock($1)", [SETUP_LOCK_KEY]);

    // Re-checked inside the lock: the emptiness test that matters is this one,
    // not whatever getSetupStatus told the client a moment ago.
    const existing = await client.query("select 1 from users limit 1");
    if (existing.rowCount) throw new ApiError(409, "setup has already been completed");

    const res = await client.query<UserRow>(
      `insert into users (email, password_hash, display_name, is_admin)
       values ($1, $2, $3, true) returning *`,
      [input.email, passwordHash, input.displayName],
    );
    return toUserDto(res.rows[0]!);
  });
}

export async function createFirstAdmin(input: {
  email: string;
  password: string;
  displayName: string;
  setupToken?: string;
}): Promise<UserDto> {
  assertTokenOk(input.setupToken);
  return insertFirstAdmin(input);
}
