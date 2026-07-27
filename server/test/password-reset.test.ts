import { beforeEach, describe, expect, it, vi } from "vitest";

// Same seam-mocking approach as invites.test.ts: DB and email are the only
// externals, mocked before import so the real module never opens a pool.
vi.mock("../src/db.js", () => ({
  query: vi.fn(),
  withTransaction: vi.fn(),
}));
vi.mock("../src/lib/email.js", () => ({
  emailer: { send: vi.fn() },
}));
vi.mock("../src/lib/passwords.js", () => ({
  hashPassword: vi.fn(async () => "new-hashed"),
  verifyPassword: vi.fn(),
}));

const db = await import("../src/db.js");
const { emailer } = await import("../src/lib/email.js");
const { requestPasswordReset, resetPassword } = await import("../src/services/auth.js");

const query = vi.mocked(db.query);
const withTransaction = vi.mocked(db.withTransaction);
const send = vi.mocked(emailer.send);

function result<T>(rows: T[]) {
  return { rows, rowCount: rows.length } as never;
}

function router(routes: Array<[RegExp, unknown[]]>) {
  return (sql: string) => {
    for (const [re, rows] of routes) if (re.test(sql)) return Promise.resolve(result(rows));
    throw new Error(`unexpected SQL in test: ${sql.slice(0, 60)}`);
  };
}

beforeEach(() => vi.clearAllMocks());

describe("requestPasswordReset", () => {
  it("is silent for an unknown address — enumeration-safe, no email sent", async () => {
    query.mockImplementation(router([[/select id from users/, []]]));
    await requestPasswordReset("nobody@example.com");
    expect(send).not.toHaveBeenCalled();
  });

  it("stores a hashed token and emails a reset link for a known address", async () => {
    let updateSql = "";
    query.mockImplementation((sql: string) => {
      if (/select id from users/.test(sql)) return Promise.resolve(result([{ id: "user-1" }]));
      updateSql = sql;
      return Promise.resolve(result([]));
    });

    await requestPasswordReset("ada@example.com");

    expect(updateSql).toMatch(/update users/);
    expect(updateSql).toMatch(/reset_token_hash/);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].to).toBe("ada@example.com");
    expect(send.mock.calls[0]![0].text).toContain("/#/reset-password?token=");
  });
});

describe("resetPassword", () => {
  function runTx(clientQuery: (sql: string, params?: unknown[]) => Promise<unknown>) {
    withTransaction.mockImplementation((fn) => fn({ query: clientQuery } as never));
  }

  it("rejects an invalid or expired token", async () => {
    runTx(router([[/reset_token_hash = \$1 and reset_expires_at > now\(\)/, []]]));
    await expect(resetPassword("bad-token", "newpassword1")).rejects.toMatchObject({
      status: 400,
    });
  });

  it("consumes the token, sets the password, and revokes existing sessions", async () => {
    const calls: string[] = [];
    runTx((sql) => {
      calls.push(sql);
      if (/reset_token_hash = \$1 and reset_expires_at > now\(\)/.test(sql)) {
        return Promise.resolve(result([{ id: "user-1" }]));
      }
      return Promise.resolve(result([]));
    });

    await resetPassword("good-token", "newpassword1");

    expect(calls.some((s) => /set reset_token_hash = null/.test(s))).toBe(true);
    expect(calls.some((s) => /set password_hash = \$1/.test(s))).toBe(true);
    expect(calls.some((s) => /update refresh_tokens set revoked_at = now\(\)/.test(s))).toBe(true);
  });

  it("a token can't be replayed — second use fails once cleared", async () => {
    let consumed = false;
    runTx((sql) => {
      if (/reset_token_hash = \$1 and reset_expires_at > now\(\)/.test(sql)) {
        if (consumed) return Promise.resolve(result([]));
        consumed = true;
        return Promise.resolve(result([{ id: "user-1" }]));
      }
      return Promise.resolve(result([]));
    });

    await resetPassword("one-time-token", "newpassword1");
    await expect(resetPassword("one-time-token", "another-password")).rejects.toMatchObject({
      status: 400,
    });
  });
});
