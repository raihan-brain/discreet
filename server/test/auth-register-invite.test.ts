import { beforeEach, describe, expect, it, vi } from "vitest";

// registerWithInvite gained email-invite enforcement: an emailed invite may only
// be redeemed once its address is verified, and only to register that same
// address. Mock the DB (and the slow password hash) to unit-test those branches.
vi.mock("../src/db.js", () => ({
  query: vi.fn(),
  withTransaction: vi.fn(),
}));
vi.mock("../src/lib/passwords.js", () => ({
  hashPassword: vi.fn(async () => "hashed"),
  verifyPassword: vi.fn(),
}));

const db = await import("../src/db.js");
const { registerWithInvite } = await import("../src/services/auth.js");
const withTransaction = vi.mocked(db.withTransaction);

/** Drive the withTransaction callback with a fake client keyed by SQL regex. */
function withInviteRow(
  inviteRow: Record<string, unknown> | undefined,
  onInsert?: () => Record<string, unknown>,
) {
  withTransaction.mockImplementation((fn) =>
    fn({
      query: (sql: string) => {
        if (/from invites where code = \$1 for update/.test(sql)) {
          return Promise.resolve({ rows: inviteRow ? [inviteRow] : [] });
        }
        if (/insert into users/.test(sql)) {
          return Promise.resolve({ rows: [onInsert?.()] });
        }
        return Promise.resolve({ rows: [] }); // update invites … used_by
      },
    } as never),
  );
}

const input = {
  inviteCode: "CODE123",
  email: "invitee@example.com",
  password: "supersecret",
  displayName: "Ada",
};

beforeEach(() => vi.clearAllMocks());

describe("registerWithInvite — email-invite enforcement", () => {
  it("rejects a code whose email is not verified yet", async () => {
    withInviteRow({
      code: "CODE123",
      used_by: null,
      grants_admin: false,
      expires_at: null,
      email: "invitee@example.com",
      verified_at: null,
    });
    await expect(registerWithInvite(input)).rejects.toMatchObject({ status: 400 });
  });

  it("rejects registering a different address than the invite targeted", async () => {
    withInviteRow({
      code: "CODE123",
      used_by: null,
      grants_admin: false,
      expires_at: null,
      email: "invitee@example.com",
      verified_at: new Date(),
    });
    await expect(
      registerWithInvite({ ...input, email: "someone-else@example.com" }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("still rejects a used or expired code", async () => {
    withInviteRow({
      code: "CODE123",
      used_by: "existing-user",
      grants_admin: false,
      expires_at: null,
      email: "invitee@example.com",
      verified_at: new Date(),
    });
    await expect(registerWithInvite(input)).rejects.toMatchObject({ status: 400 });
  });

  it("accepts a verified email invite when the address matches (case-insensitively)", async () => {
    withInviteRow(
      {
        code: "CODE123",
        used_by: null,
        grants_admin: false,
        expires_at: null,
        email: "invitee@example.com",
        verified_at: new Date(),
      },
      () => ({
        id: "user-1",
        email: "INVITEE@example.com",
        password_hash: "hashed",
        display_name: "Ada",
        is_admin: false,
        created_at: new Date(),
      }),
    );

    const user = await registerWithInvite({ ...input, email: "INVITEE@example.com" });
    expect(user).toMatchObject({ id: "user-1", displayName: "Ada", isAdmin: false });
  });

  it("leaves manual (no-email) invites unaffected", async () => {
    withInviteRow(
      {
        code: "CODE123",
        used_by: null,
        grants_admin: true,
        expires_at: null,
        email: null, // manual invite
        verified_at: null,
      },
      () => ({
        id: "user-2",
        email: "anyone@example.com",
        password_hash: "hashed",
        display_name: "Ada",
        is_admin: true,
        created_at: new Date(),
      }),
    );

    const user = await registerWithInvite({ ...input, email: "anyone@example.com" });
    expect(user.isAdmin).toBe(true);
  });
});
