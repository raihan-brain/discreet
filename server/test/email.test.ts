import { afterEach, describe, expect, it, vi } from "vitest";
import { emailer } from "../src/lib/email.js";

// With no SMTP_HOST in the test env, createEmailer() yields the logging
// transport, so send() should resolve and print the message rather than
// attempting a real delivery.
describe("emailer (log transport)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs the recipient, subject and body without throwing", async () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    await expect(
      emailer.send({ to: "a@b.com", subject: "Hi", text: "body here" }),
    ).resolves.toBeUndefined();

    const logged = spy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("a@b.com");
    expect(logged).toContain("Hi");
    expect(logged).toContain("body here");
  });
});
