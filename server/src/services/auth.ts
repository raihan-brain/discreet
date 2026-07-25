import { query, withTransaction } from "../db.js";
import { config } from "../config.js";
import { ApiError } from "../lib/errors.js";
import { hashPassword, verifyPassword } from "../lib/passwords.js";
import {
  hashRefreshToken,
  newRefreshToken,
  signAccessToken,
} from "../lib/tokens.js";
import { toUserDto, type UserDto, type UserRow } from "../types.js";

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export async function issueTokenPair(userId: string): Promise<TokenPair> {
  const refreshToken = newRefreshToken();
  await query(
    `insert into refresh_tokens (user_id, token_hash, expires_at)
     values ($1, $2, now() + make_interval(days => $3))`,
    [userId, hashRefreshToken(refreshToken), config.refreshTokenTtlDays],
  );
  return { accessToken: await signAccessToken(userId), refreshToken };
}

export async function registerWithInvite(input: {
  inviteCode: string;
  email: string;
  password: string;
  displayName: string;
}): Promise<UserDto> {
  const passwordHash = await hashPassword(input.password);

  return withTransaction(async (client) => {
    // FOR UPDATE serializes concurrent redemptions of the same code.
    const invite = await client.query<{
      code: string;
      used_by: string | null;
      grants_admin: boolean;
      expires_at: Date | null;
      email: string | null;
      verified_at: Date | null;
    }>(
      `select code, used_by, grants_admin, expires_at, email, verified_at
       from invites where code = $1 for update`,
      [input.inviteCode],
    );
    const inv = invite.rows[0];
    if (!inv || inv.used_by || (inv.expires_at && inv.expires_at < new Date())) {
      throw new ApiError(400, "invalid or expired invite code");
    }

    // Email invites are bound to a verified address: the code is only valid once
    // that address is confirmed, and only for registering that same address.
    if (inv.email) {
      if (!inv.verified_at) throw new ApiError(400, "this invite's email is not verified yet");
      if (inv.email.toLowerCase() !== input.email.trim().toLowerCase()) {
        throw new ApiError(400, "this invite is for a different email address");
      }
    }

    let user: UserRow;
    try {
      const res = await client.query<UserRow>(
        `insert into users (email, password_hash, display_name, is_admin)
         values ($1, $2, $3, $4) returning *`,
        [input.email, passwordHash, input.displayName, inv.grants_admin],
      );
      user = res.rows[0]!;
    } catch (err) {
      if ((err as { code?: string }).code === "23505") {
        throw new ApiError(409, "email already registered");
      }
      throw err;
    }

    await client.query(
      "update invites set used_by = $1, used_at = now() where code = $2",
      [user.id, inv.code],
    );
    return toUserDto(user);
  });
}

export async function login(email: string, password: string): Promise<UserDto> {
  const res = await query<UserRow>(
    "select * from users where lower(email) = lower($1)",
    [email],
  );
  const user = res.rows[0];
  // Same error for unknown email and bad password — no account enumeration.
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    throw new ApiError(401, "invalid email or password");
  }
  return toUserDto(user);
}

/** Rotates the refresh token: the presented one is revoked, a new pair issued. */
export async function refreshTokenPair(refreshToken: string): Promise<TokenPair> {
  const res = await query<{ user_id: string }>(
    `update refresh_tokens set revoked_at = now()
     where token_hash = $1 and revoked_at is null and expires_at > now()
     returning user_id`,
    [hashRefreshToken(refreshToken)],
  );
  const row = res.rows[0];
  if (!row) throw new ApiError(401, "invalid refresh token");
  return issueTokenPair(row.user_id);
}

export async function revokeRefreshToken(refreshToken: string): Promise<void> {
  await query(
    "update refresh_tokens set revoked_at = now() where token_hash = $1 and revoked_at is null",
    [hashRefreshToken(refreshToken)],
  );
}

export async function getUser(userId: string): Promise<UserDto> {
  const res = await query<UserRow>("select * from users where id = $1", [userId]);
  const user = res.rows[0];
  if (!user) throw new ApiError(404, "user not found");
  return toUserDto(user);
}
