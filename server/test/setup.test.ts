import { afterEach, describe, expect, it, vi } from "vitest";

// First-run setup is the one route that creates an account with no invite and
// no caller identity, so its guards are the whole feature. Mock the DB (and the
// slow password hash) to unit-test them.
vi.mock("../src/db.js", () => ({
  query: vi.fn(),
  withTransaction: vi.fn(),
}));
vi.mock("../src/lib/passwords.js", () => ({
  hashPassword: vi.fn(async () => "hashed"),
  verifyPassword: vi.fn(),
}));

const db = await import("../src/db.js");
const { config } = await import("../src/config.js");
const { createFirstAdmin, getSetupStatus } = await import("../src/services/setup.js");

const query = vi.mocked(db.query);
const withTransaction = vi.mocked(db.withTransaction);

const input = {
  email: "admin@example.com",
  password: "hunter2hunter2",
  displayName: "Admin",
};

const adminRow = {
  id: "u1",
  email: input.email,
  password_hash: "hashed",
  display_name: input.displayName,
  is_admin: true,
  created_at: new Date(),
};

/**
 * Drive the withTransaction callback with a fake client. `existingUsers` is
 * what the in-lock emptiness check sees; `sql` collects every statement so the
 * lock's presence and ordering can be asserted.
 */
function withUsers(existingUsers: number) {
  const sql: string[] = [];
  withTransaction.mockImplementation((fn) =>
    fn({
      query: (text: string) => {
        sql.push(text);
        if (/pg_advisory_xact_lock/.test(text)) return Promise.resolve({ rows: [] });
        if (/select 1 from users/.test(text)) {
          return Promise.resolve({ rowCount: existingUsers, rows: [] });
        }
        return Promise.resolve({ rows: [adminRow] }); // insert into users
      },
    } as never),
  );
  return sql;
}

afterEach(() => {
  config.isProd = false;
  config.setupToken = undefined;
  vi.clearAllMocks();
});

describe("getSetupStatus", () => {
  it("reports needsSetup while the users table is empty", async () => {
    query.mockResolvedValue({ rowCount: 0, rows: [] } as never);
    expect(await getSetupStatus()).toEqual({ needsSetup: true, tokenRequired: false });
  });

  it("requires a token in production", async () => {
    config.isProd = true;
    query.mockResolvedValue({ rowCount: 0, rows: [] } as never);
    expect(await getSetupStatus()).toEqual({ needsSetup: true, tokenRequired: true });
  });

  it("requires a token in dev too when one is configured", async () => {
    config.setupToken = "s3cret";
    query.mockResolvedValue({ rowCount: 0, rows: [] } as never);
    expect(await getSetupStatus()).toEqual({ needsSetup: true, tokenRequired: true });
  });

  it("says nothing about tokens once an account exists", async () => {
    config.setupToken = "s3cret";
    query.mockResolvedValue({ rowCount: 1, rows: [{}] } as never);
    // No tokenRequired key at all — whether a token is set isn't public info.
    expect(await getSetupStatus()).toEqual({ needsSetup: false });
  });
});

describe("createFirstAdmin", () => {
  it("creates an admin on an empty instance in dev with no token configured", async () => {
    const sql = withUsers(0);
    const user = await createFirstAdmin(input);

    expect(user).toEqual({
      id: "u1",
      email: input.email,
      displayName: input.displayName,
      isAdmin: true,
    });
    expect(sql.some((s) => /insert into users/.test(s) && /is_admin/.test(s))).toBe(true);
  });

  it("takes the advisory lock before checking whether users exist", async () => {
    const sql = withUsers(0);
    await createFirstAdmin(input);

    const lockAt = sql.findIndex((s) => /pg_advisory_xact_lock/.test(s));
    const checkAt = sql.findIndex((s) => /select 1 from users/.test(s));
    expect(lockAt).toBeGreaterThanOrEqual(0);
    expect(lockAt).toBeLessThan(checkAt);
  });

  it("refuses once any account exists", async () => {
    withUsers(1);
    await expect(createFirstAdmin(input)).rejects.toMatchObject({
      status: 409,
      message: "setup has already been completed",
    });
  });

  it("rejects a wrong token without touching the database", async () => {
    config.setupToken = "s3cret";
    withUsers(0);
    await expect(createFirstAdmin({ ...input, setupToken: "wrong" })).rejects.toMatchObject({
      status: 401,
    });
    expect(withTransaction).not.toHaveBeenCalled();
  });

  it("rejects a missing token when one is configured", async () => {
    config.setupToken = "s3cret";
    withUsers(0);
    await expect(createFirstAdmin(input)).rejects.toMatchObject({ status: 401 });
  });

  it("accepts the configured token", async () => {
    config.setupToken = "s3cret";
    withUsers(0);
    const user = await createFirstAdmin({ ...input, setupToken: "s3cret" });
    expect(user.isAdmin).toBe(true);
  });

  it("fails closed in production when no token is configured", async () => {
    config.isProd = true;
    withUsers(0);
    // Never open-by-default on a public deploy — a missing SETUP_TOKEN is an
    // operator error, not an invitation.
    await expect(createFirstAdmin({ ...input, setupToken: "anything" })).rejects.toMatchObject({
      status: 503,
    });
    expect(withTransaction).not.toHaveBeenCalled();
  });
});
