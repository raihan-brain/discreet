import { invoke } from "@tauri-apps/api/core";

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Reflects the total unread count on the OS taskbar (Windows/Linux) or dock
 * (macOS) icon, so new messages are visible while the window is minimized —
 * mirrors the existing `document.title` unread indicator. No-op outside a
 * Tauri window (e.g. `npm run dev` in a plain browser).
 */
export function setUnreadBadge(count: number): void {
  if (!isTauri()) return;
  void invoke("set_unread_badge", { count }).catch(() => {
    // best-effort — not every OS/desktop environment supports a badge
  });
}
