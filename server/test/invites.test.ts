import { beforeEach, describe, expect, it, vi } from "vitest";
// Type-only, so it is erased at compile time and never evaluates the module
// ahead of the vi.mock calls below.
import type { InviteRow } from "../src/services/invites.js";

// The invites service is DB- and email-coupled; mock both seams so these are
// true unit tests (no pg pool, no mail). db.js is mocked before import so the
// real module never constructs a connection pool.
vi.mock("../src/db.js", () => ({
  query: vi.fn(),
  withTransaction: vi.fn(),
}));
vi.mock("../src/lib/email.js", () => ({
  emailer: { send: vi.fn() },
}));

const db = await import("../src/db.js");
const { emailer } = await import("../src/lib/email.js");
const {
  createEmailInvite,
  verifyInviteEmail,
  resendVerification,
  listInvites,
  generateInviteCode,
} = await import("../src/services/invites.js");

const query = vi.mocked(db.query);
const withTransaction = vi.mocked(db.withTransaction);
const send = vi.mocked(emailer.send);

/** A pg-style result. rowCount matters for the "already registered" guard. */
function result<T>(rows: T[]) {
  return { rows, rowCount: rows.length } as never;
}

/**
 * Routes a SQL string to a canned result by matching the first regex whose
 * key tests true — keeps each test's DB behaviour declarative.
 */
function router(routes: Array<[RegExp, unknown[]]>) {
  return (sql: string) => {
    for (const [re, rows] of routes) if (re.test(sql)) return Promise.resolve(result(rows));
    throw new Error(`unexpected SQL in test: ${sql.slice(0, 60)}`);
  };
}

const INVITE_ROW: InviteRow = {
  code: "CODE123",
  email: "invitee@example.com",
  grants_admin: false,
  created_at: new Date("2026-01-01T00:00:00Z"),
  expires_at: null,
  used_at: null,
  verified_at: null,
  verify_expires_at: new Date("2999-01-01T00:00:00Z"),
  used_by_name: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  send.mockResolvedValue(undefined);
});

describe("generateInviteCode", () => {
  it("produces unique, url-safe, high-entropy codes", () => {
    const a = generateInviteCode();
    const b = generateInviteCode();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(a.length).toBeGreaterThanOrEqual(12);
  });
});

describe("createEmailInvite", () => {
  it("rejects an address that already has an account", async () => {
    query.mockImplementation(router([[/from users/, [{ "?column?": 1 }]]]));
    await expect(
      createEmailInvite({ email: "taken@example.com", grantsAdmin: false, expiresInHours: null, createdBy: "admin" }),
    ).rejects.toMatchObject({ status: 409 });
    expect(send).not.toHaveBeenCalled();
  });

  it("mints the invite, emails a verification link, and returns a pending dto", async () => {
    query.mockImplementation(
      router([
        [/from users/, []], // not registered
        [/insert into invites/, []], // insert ok
        [/from invites i left join/, [INVITE_ROW]], // getInvite reload
      ]),
    );

    const dto = await createEmailInvite({
      email: "invitee@example.com",
      grantsAdmin: false,
      expiresInHours: null,
      createdBy: "admin",
    });

    expect(dto).toMatchObject({ email: "invitee@example.com", status: "pending" });
    expect(dto.code).toBe("CODE123");

    // Verification email — not the code — goes out, with a hash-router link.
    expect(send).toHaveBeenCalledTimes(1);
    const msg = send.mock.calls[0]![0];
    expect(msg.to).toBe("invitee@example.com");
    expect(msg.text).toContain("/#/verify-invite?token=");
    expect(msg.text).not.toContain("CODE123");
  });

  it("stores only a token hash, never the raw token, in the DB", async () => {
    query.mockImplementation(
      router([
        [/from users/, []],
        [/insert into invites/, []],
        [/from invites i left join/, [INVITE_ROW]],
      ]),
    );
    await createEmailInvite({ email: "invitee@example.com", grantsAdmin: false, expiresInHours: null, createdBy: "admin" });

    // Pull the raw token out of the emailed link…
    const link = send.mock.calls[0]![0].text.match(/token=([^\s]+)/)![1]!;
    const rawToken = decodeURIComponent(link);

    // …and confirm what was persisted is its sha256 hash, not the token itself.
    const insertParams = query.mock.calls.find((c) => /insert into invites/.test(c[0]))![1] as string[];
    expect(insertParams).not.toContain(rawToken);
    expect(insertParams.some((p) => typeof p === "string" && /^[a-f0-9]{64}$/.test(p))).toBe(true);
  });
});

describe("verifyInviteEmail", () => {
  // verifyInviteEmail runs inside withTransaction(fn) with a client; drive it
  // by invoking the passed callback with a fake client.
  function runTx(clientQuery: (sql: string, params?: unknown[]) => Promise<unknown>) {
    withTransaction.mockImplementation((fn) => fn({ query: clientQuery } as never));
  }

  it("rejects an unknown token", async () => {
    runTx(router([[/for update/, []]]));
    await expect(verifyInviteEmail("bogus")).rejects.toMatchObject({ status: 400 });
    expect(send).not.toHaveBeenCalled();
  });

  it("rejects an already-used invite", async () => {
    runTx(router([[/for update/, [{ ...INVITE_ROW, used_by: "someone" }]]]));
    await expect(verifyInviteEmail("t")).rejects.toMatchObject({ status: 400 });
  });

  it("rejects an expired verification link", async () => {
    runTx(
      router([
        [/for update/, [{ ...INVITE_ROW, used_by: null, verified_at: null, verify_expires_at: new Date("2000-01-01") }]],
      ]),
    );
    await expect(verifyInviteEmail("t")).rejects.toMatchObject({ status: 400 });
  });

  it("rejects a second visit to an already-verified link (single-use)", async () => {
    runTx(router([[/for update/, [{ ...INVITE_ROW, used_by: null, verified_at: new Date() }]]]));
    await expect(verifyInviteEmail("t")).rejects.toMatchObject({ status: 400 });
    expect(send).not.toHaveBeenCalled();
  });

  it("confirms the address, emails the code, and returns it", async () => {
    const calls: string[] = [];
    runTx((sql) => {
      calls.push(sql);
      if (/for update/.test(sql)) {
        return Promise.resolve(result([{ ...INVITE_ROW, used_by: null, verified_at: null }]));
      }
      return Promise.resolve(result([])); // the update
    });

    const res = await verifyInviteEmail("t");
    expect(res).toEqual({ email: "invitee@example.com", code: "CODE123" });
    expect(calls.some((s) => /update invites set verified_at = now\(\), sent_at = now\(\)/.test(s))).toBe(true);

    // The invite email carries the actual code.
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].text).toContain("CODE123");
  });
});

describe("resendVerification", () => {
  it("404s when there is no email invite with that code", async () => {
    query.mockImplementation(router([[/select email, used_by, verified_at/, []]]));
    await expect(resendVerification("nope")).rejects.toMatchObject({ status: 404 });
  });

  it("refuses to resend an already-verified invite", async () => {
    query.mockImplementation(
      router([[/select email, used_by, verified_at/, [{ email: "a@b.com", used_by: null, verified_at: new Date() }]]]),
    );
    await expect(resendVerification("CODE123")).rejects.toMatchObject({ status: 400 });
    expect(send).not.toHaveBeenCalled();
  });

  it("issues a fresh link and re-emails it while pending", async () => {
    query.mockImplementation(
      router([
        [/select email, used_by, verified_at/, [{ email: "invitee@example.com", used_by: null, verified_at: null }]],
        [/update invites\s+set verify_token_hash/, []],
        [/from invites i left join/, [INVITE_ROW]],
      ]),
    );
    const dto = await resendVerification("CODE123");
    expect(dto.status).toBe("pending");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].text).toContain("/#/verify-invite?token=");
  });
});

describe("listInvites status derivation", () => {
  const base = { ...INVITE_ROW };
  const cases: Array<[string, Partial<typeof base>, string]> = [
    ["used", { used_at: new Date(), used_by_name: "Ada" }, "used"],
    ["manual/unused", { email: null }, "unused"],
    ["verified but not registered", { verified_at: new Date() }, "sent"],
    ["lapsed link", { verify_expires_at: new Date("2000-01-01") }, "expired"],
    ["awaiting click", {}, "pending"],
  ];

  it.each(cases)("maps %s → %s", async (_label, overrides, expected) => {
    query.mockImplementation(router([[/from invites i left join/, [{ ...base, ...overrides }]]]));
    const [dto] = await listInvites();
    expect(dto!.status).toBe(expected);
  });
});
