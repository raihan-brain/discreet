import { describe, expect, it } from "vitest";
import {
  hashInviteToken,
  hashRefreshToken,
  newInviteToken,
  newRefreshToken,
  signAccessToken,
  verifyAccessToken,
} from "../src/lib/tokens.js";

describe("access tokens", () => {
  it("round-trips the user id", async () => {
    const token = await signAccessToken("user-123");
    expect(await verifyAccessToken(token)).toBe("user-123");
  });

  it("rejects tampered tokens", async () => {
    const token = await signAccessToken("user-123");
    const [h, p, s] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ sub: "user-999" })).toString("base64url");
    expect(await verifyAccessToken(`${h}.${forged}.${s}`)).toBeNull();
    expect(await verifyAccessToken(`${h}.${p}.AAAA`)).toBeNull();
    expect(await verifyAccessToken("garbage")).toBeNull();
  });
});

describe("refresh tokens", () => {
  it("generates unique high-entropy tokens", () => {
    const a = newRefreshToken();
    const b = newRefreshToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(43); // 32 bytes base64url
  });

  it("hashes deterministically", () => {
    const t = newRefreshToken();
    expect(hashRefreshToken(t)).toBe(hashRefreshToken(t));
    expect(hashRefreshToken(t)).not.toContain(t);
  });
});

describe("invite verification tokens", () => {
  it("generates unique high-entropy tokens", () => {
    const a = newInviteToken();
    const b = newInviteToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(43); // 32 bytes base64url
  });

  it("hashes deterministically and never echoes the raw token", () => {
    const t = newInviteToken();
    expect(hashInviteToken(t)).toBe(hashInviteToken(t));
    expect(hashInviteToken(t)).not.toContain(t);
    expect(hashInviteToken(t)).toHaveLength(64); // sha256 hex
  });

  it("maps different tokens to different hashes", () => {
    expect(hashInviteToken(newInviteToken())).not.toBe(hashInviteToken(newInviteToken()));
  });
});
