// Message content-type domain logic, kept pure (no store/DOM/crypto side
// effects) so it can be reused and unit-tested in isolation. Mirrors the
// server's content-type enum in server/src/schemas.ts.

import { E2EE_CONTENT_TYPE } from "./crypto.js";

export const CONTENT_TYPES = {
  text: "text/plain",
  e2eeText: E2EE_CONTENT_TYPE, // application/x-e2ee
  attach: "application/x-attachment",
  e2eeAttach: "application/x-e2ee-attachment",
} as const;

/** True when the payload is end-to-end encrypted (text or attachment). */
export function isEncryptedType(t: string): boolean {
  return t === CONTENT_TYPES.e2eeText || t === CONTENT_TYPES.e2eeAttach;
}

/** True when the message carries an image attachment (encrypted or not). */
export function isAttachmentType(t: string): boolean {
  return t === CONTENT_TYPES.attach || t === CONTENT_TYPES.e2eeAttach;
}

/** Short sidebar-preview / notification text for any message. */
export function previewText(contentType: string, content: string): string {
  if (isAttachmentType(contentType)) return "📷 Photo";
  return content;
}
