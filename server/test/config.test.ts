import { describe, expect, it } from "vitest";
import { parseIntEnv } from "../src/config.js";

describe("parseIntEnv", () => {
  it("returns the fallback when the value is undefined", () => {
    expect(parseIntEnv(undefined, 8787)).toBe(8787);
  });

  it("returns the fallback for an empty or whitespace-only value", () => {
    expect(parseIntEnv("", 8787)).toBe(8787);
    expect(parseIntEnv("   ", 8787)).toBe(8787);
  });

  it("parses a valid positive integer", () => {
    expect(parseIntEnv("3000", 8787)).toBe(3000);
  });

  it("falls back for non-numeric or partially-numeric input", () => {
    expect(parseIntEnv("8787abc", 8787)).toBe(8787);
    expect(parseIntEnv("abc", 8787)).toBe(8787);
  });

  it("falls back for zero, negative, and non-integer values", () => {
    expect(parseIntEnv("0", 8787)).toBe(8787);
    expect(parseIntEnv("-1", 8787)).toBe(8787);
    expect(parseIntEnv("12.5", 8787)).toBe(8787);
  });
});
