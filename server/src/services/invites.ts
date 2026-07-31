import { randomBytes } from "node:crypto";
import { query, withTransaction } from "../db.js";
import { config } from "../config.js";
import { ApiError } from "../lib/errors.js";
import { emailer } from "../lib/email.js";
import { hashInviteToken, newInviteToken } from "../lib/tokens.js";

export function generateInviteCode(): string {
  return randomBytes(9).toString("base64url"); // 12 chars, 72 bits of entropy
}

/**
 * Lifecycle of an email invite:
 *   pending  → verification link emailed, awaiting the recipient's click
 *   sent     → email verified, invite code emailed, awaiting registration
 *   used     → an account was created with the code
 *   expired  → the verification link lapsed before it was clicked
 * Manual (CLI / "generate") invites carry no email and are just unused/used.
 */
export type InviteStatus = "pending" | "sent" | "used" | "expired" | "unused";

export interface InviteDto {
  code: string;
  email: string | null;
  grantsAdmin: boolean;
  status: InviteStatus;
  createdAt: string;
  expiresAt: string | null;
  usedAt: string | null;
  usedByName: string | null;
}

export interface InviteRow {
  code: string;
  email: string | null;
  grants_admin: boolean;
  created_at: Date;
  expires_at: Date | null;
  used_at: Date | null;
  verified_at: Date | null;
  verify_expires_at: Date | null;
  used_by_name: string | null;
}

function statusOf(r: InviteRow): InviteStatus {
  if (r.used_at) return "used";
  if (!r.email) return "unused";
  if (r.verified_at) return "sent";
  if (r.verify_expires_at && r.verify_expires_at < new Date()) return "expired";
  return "pending";
}

function toInviteDto(r: InviteRow): InviteDto {
  return {
    code: r.code,
    email: r.email,
    grantsAdmin: r.grants_admin,
    status: statusOf(r),
    createdAt: r.created_at.toISOString(),
    expiresAt: r.expires_at?.toISOString() ?? null,
    usedAt: r.used_at?.toISOString() ?? null,
    usedByName: r.used_by_name,
  };
}

const INVITE_COLUMNS = `i.code, i.email, i.grants_admin, i.created_at, i.expires_at,
       i.used_at, i.verified_at, i.verify_expires_at, u.display_name as used_by_name`;

// --- emails ------------------------------------------------------------------

function verifyLink(token: string): string {
  // Hash history (see app/src/router.ts): client routes live under /#/.
  return `${config.appUrl}/#/verify-invite?token=${encodeURIComponent(token)}`;
}

function joinLink(code: string, email: string): string {
  const q = new URLSearchParams({ code, email });
  return `${config.appUrl}/#/login?${q.toString()}`;
}

async function sendVerificationEmail(email: string, token: string): Promise<void> {
  const link = verifyLink(token);
  await emailer.send({
    to: email,
    subject: "Confirm your email to join Chat",
    text:
      `You've been invited to Chat.\n\n` +
      `Confirm this email address to receive your invite:\n${link}\n\n` +
      `This link expires in ${config.inviteVerifyTtlHours} hours. ` +
      `If you weren't expecting this, you can ignore this email.`,
  });
}

async function sendInviteEmail(email: string, code: string): Promise<void> {
  const link = joinLink(code, email);
  await emailer.send({
    to: email,
    subject: "Your Chat invite is ready",
    text:
      `Your email is confirmed — here's your invite.\n\n` +
      `Invite code: ${code}\n\n` +
      `Finish setting up your account:\n${link}\n\n` +
      `This code is single-use and tied to ${email}.`,
  });
}

// --- operations --------------------------------------------------------------

export async function createEmailInvite(input: {
  email: string;
  grantsAdmin: boolean;
  expiresInHours: number | null;
  createdBy: string;
}): Promise<InviteDto> {
  const email = input.email.trim();

  // No point inviting an address that already has an account.
  const existing = await query("select 1 from users where lower(email) = lower($1)", [email]);
  if (existing.rowCount) throw new ApiError(409, "that email already has an account");

  const code = generateInviteCode();
  const token = newInviteToken();

  await query(
    `insert into invites
       (code, created_by, grants_admin, expires_at, email, verify_token_hash, verify_expires_at)
     values ($1, $2, $3,
             case when $4::int is null then null else now() + make_interval(hours => $4::int) end,
             $5, $6, now() + make_interval(hours => $7::int))`,
    [
      code,
      input.createdBy,
      input.grantsAdmin,
      input.expiresInHours,
      email,
      hashInviteToken(token),
      config.inviteVerifyTtlHours,
    ],
  );

  await sendVerificationEmail(email, token);
  return getInvite(code);
}

/**
 * Redeems a verification token: confirms the address and emails the invite code.
 * Idempotent — clicking the link twice returns the same code without re-sending.
 * Returns the address and code so the calling browser can proceed to register.
 */
export async function verifyInviteEmail(
  rawToken: string,
): Promise<{ email: string; code: string }> {
  return withTransaction(async (client) => {
    const res = await client.query<{
      code: string;
      email: string | null;
      used_by: string | null;
      verified_at: Date | null;
      verify_expires_at: Date | null;
    }>(
      `select code, email, used_by, verified_at, verify_expires_at
       from invites where verify_token_hash = $1 for update`,
      [hashInviteToken(rawToken)],
    );
    const inv = res.rows[0];
    if (!inv || !inv.email) throw new ApiError(400, "invalid verification link");
    if (inv.used_by) throw new ApiError(400, "this invite has already been used");

    // Single-use: a second visit to the same link is rejected, not replayed.
    if (inv.verified_at) throw new ApiError(400, "this verification link has already been used");

    if (inv.verify_expires_at && inv.verify_expires_at < new Date()) {
      throw new ApiError(400, "this verification link has expired");
    }

    await client.query(
      "update invites set verified_at = now(), sent_at = now() where code = $1",
      [inv.code],
    );
    await sendInviteEmail(inv.email, inv.code);
    return { email: inv.email, code: inv.code };
  });
}

/** Re-issues a fresh verification link for an invite still awaiting confirmation. */
export async function resendVerification(code: string): Promise<InviteDto> {
  const res = await query<{
    email: string | null;
    used_by: string | null;
    verified_at: Date | null;
  }>("select email, used_by, verified_at from invites where code = $1", [code]);
  const inv = res.rows[0];
  if (!inv || !inv.email) throw new ApiError(404, "no email invite with that code");
  if (inv.used_by) throw new ApiError(400, "this invite has already been used");
  if (inv.verified_at) throw new ApiError(400, "this email is already verified");

  const token = newInviteToken();
  await query(
    `update invites
       set verify_token_hash = $1, verify_expires_at = now() + make_interval(hours => $2::int)
     where code = $3`,
    [hashInviteToken(token), config.inviteVerifyTtlHours, code],
  );
  await sendVerificationEmail(inv.email, token);
  return getInvite(code);
}

export async function getInvite(code: string): Promise<InviteDto> {
  const res = await query<InviteRow>(
    `select ${INVITE_COLUMNS}
     from invites i left join users u on u.id = i.used_by
     where i.code = $1`,
    [code],
  );
  const row = res.rows[0];
  if (!row) throw new ApiError(404, "invite not found");
  return toInviteDto(row);
}

export async function listInvites(): Promise<InviteDto[]> {
  const res = await query<InviteRow>(
    `select ${INVITE_COLUMNS}
     from invites i left join users u on u.id = i.used_by
     order by i.created_at desc`,
  );
  return res.rows.map(toInviteDto);
}
