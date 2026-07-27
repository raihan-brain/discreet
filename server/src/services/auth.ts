import { query, withTransaction } from "../db.js";
import { config } from "../config.js";
import { ApiError } from "../lib/errors.js";
import { emailer } from "../lib/email.js";
import { hashPassword, verifyPassword } from "../lib/passwords.js";
import {
  hashRefreshToken,
  hashResetToken,
  newRefreshToken,
  newResetToken,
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

/**
 * Emails a reset link if the address has an account. Always succeeds from
 * the caller's point of view (enumeration-safe, same principle as login's
 * identical error for unknown email vs. wrong password) — the response
 * never reveals whether the address exists.
 */
export async function requestPasswordReset(email: string): Promise<void> {
  const res = await query<{ id: string }>(
    "select id from users where lower(email) = lower($1)",
    [email.trim()],
  );
  const user = res.rows[0];
  if (!user) return;

  const token = newResetToken();
  await query(
    `update users
       set reset_token_hash = $1, reset_expires_at = now() + make_interval(mins => $2::int)
     where id = $3`,
    [hashResetToken(token), config.passwordResetTtlMinutes, user.id],
  );

  const link = `${config.appUrl}/#/reset-password?token=${encodeURIComponent(token)}`;
  await emailer.send({
    to: email,
    subject: "Reset your Chat password",
    text:
      `Someone (hopefully you) asked to reset the password on this account.\n\n` +
      `Choose a new password:\n${link}\n\n` +
      `This link expires in ${config.passwordResetTtlMinutes} minutes and works once. ` +
      `If you didn't request this, you can ignore this email — your password hasn't changed.`,
  });
}

/**
 * Consumes a reset token and sets the new password. The token is cleared in
 * the same guarded UPDATE that looks it up (mirrors refreshTokenPair's
 * rotate-then-issue pattern) so a replayed or concurrently-used token can
 * never succeed twice, without needing a row lock.
 */
export async function resetPassword(token: string, newPassword: string): Promise<void> {
  const passwordHash = await hashPassword(newPassword);

  return withTransaction(async (client) => {
    const res = await client.query<{ id: string }>(
      `update users
         set reset_token_hash = null, reset_expires_at = null
       where reset_token_hash = $1 and reset_expires_at > now()
       returning id`,
      [hashResetToken(token)],
    );
    const user = res.rows[0];
    if (!user) throw new ApiError(400, "invalid or expired reset link");

    await client.query("update users set password_hash = $1 where id = $2", [
      passwordHash,
      user.id,
    ]);
    // A password reset invalidates every existing session — if this was
    // triggered by a compromise, this signs out whoever else is logged in.
    await client.query(
      "update refresh_tokens set revoked_at = now() where user_id = $1 and revoked_at is null",
      [user.id],
    );
  });
}

export async function getUser(userId: string): Promise<UserDto> {
  const res = await query<UserRow>("select * from users where id = $1", [userId]);
  const user = res.rows[0];
  if (!user) throw new ApiError(404, "user not found");
  return toUserDto(user);
}
