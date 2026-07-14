import { getAccessToken, tryRefresh, wsUrl } from "./api.js";
import type { ClientEvent, ServerEvent } from "../types.js";

// Cloud Run closes WebSockets at its request timeout, and laptops sleep —
// reconnection is a normal part of life, not an error path (ADR-002 §3).
export class ChatSocket {
  private ws: WebSocket | null = null;
  private attempts = 0;
  private stopped = false;
  private everConnected = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly onEvent: (event: ServerEvent) => void,
    /** Fired on every re-established connection — caller resyncs state. */
    private readonly onReconnect: () => void,
  ) {}

  async connect(): Promise<void> {
    if (this.stopped) return;
    // The access token may have expired while we were disconnected.
    if (!getAccessToken()) await tryRefresh();

    const ws = new WebSocket(wsUrl());
    this.ws = ws;

    ws.onopen = () => {
      this.attempts = 0;
      if (this.everConnected) this.onReconnect();
      this.everConnected = true;
    };
    ws.onmessage = (msg) => {
      try {
        this.onEvent(JSON.parse(msg.data as string) as ServerEvent);
      } catch {
        // ignore malformed frames
      }
    };
    ws.onclose = async (ev) => {
      if (this.stopped) return;
      if (ev.code === 4401) await tryRefresh(); // token rejected — renew first
      this.scheduleReconnect();
    };
    ws.onerror = () => ws.close();
  }

  private scheduleReconnect(): void {
    const base = Math.min(30_000, 1000 * 2 ** this.attempts);
    const delay = base / 2 + Math.random() * (base / 2); // jitter
    this.attempts += 1;
    this.reconnectTimer = setTimeout(() => void this.connect(), delay);
  }

  /** Returns false if the socket isn't open (caller falls back to REST). */
  send(event: ClientEvent): boolean {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(event));
      return true;
    }
    return false;
  }

  close(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = null;
  }
}
