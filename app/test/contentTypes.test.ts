import { describe, expect, it } from "vitest";
import {
  CONTENT_TYPES,
  isAttachmentType,
  isEncryptedType,
  previewText,
} from "../src/lib/contentTypes.js";

describe("isEncryptedType", () => {
  it("is true only for the two e2ee content types", () => {
    expect(isEncryptedType(CONTENT_TYPES.e2eeText)).toBe(true);
    expect(isEncryptedType(CONTENT_TYPES.e2eeAttach)).toBe(true);
    expect(isEncryptedType(CONTENT_TYPES.text)).toBe(false);
    expect(isEncryptedType(CONTENT_TYPES.attach)).toBe(false);
    expect(isEncryptedType("something/else")).toBe(false);
  });
});

describe("isAttachmentType", () => {
  it("is true for plain and encrypted attachments only", () => {
    expect(isAttachmentType(CONTENT_TYPES.attach)).toBe(true);
    expect(isAttachmentType(CONTENT_TYPES.e2eeAttach)).toBe(true);
    expect(isAttachmentType(CONTENT_TYPES.text)).toBe(false);
    expect(isAttachmentType(CONTENT_TYPES.e2eeText)).toBe(false);
  });
});

describe("previewText", () => {
  it("returns a photo label for attachment messages regardless of caption", () => {
    expect(previewText(CONTENT_TYPES.attach, "vacation.jpg")).toBe("📷 Photo");
    expect(previewText(CONTENT_TYPES.e2eeAttach, "")).toBe("📷 Photo");
  });

  it("passes plain text through unchanged", () => {
    expect(previewText(CONTENT_TYPES.text, "hello world")).toBe("hello world");
  });

  it("returns the (already-decrypted) content for e2ee text", () => {
    expect(previewText(CONTENT_TYPES.e2eeText, "decrypted")).toBe("decrypted");
  });
});
