import type { WebSocket } from "ws";
import type { ServerEvent } from "../events.js";

interface TrackedSocket extends WebSocket {
  isAlive?: boolean;
}

// Registry of this instance's live sockets, keyed by user id (a user may have
// several devices/windows connected).
class Hub {
  private sockets = new Map<string, Set<TrackedSocket>>();

  /** Returns true if this is the user's first live connection (went online). */
  add(userId: string, socket: TrackedSocket): boolean {
    socket.isAlive = true;
    socket.on("pong", () => {
      socket.isAlive = true;
    });
    let set = this.sockets.get(userId);
    const first = !set || set.size === 0;
    if (!set) {
      set = new Set();
      this.sockets.set(userId, set);
    }
    set.add(socket);
    return first;
  }

  /** Returns true if this was the user's last live connection (went offline). */
  remove(userId: string, socket: TrackedSocket): boolean {
    const set = this.sockets.get(userId);
    if (!set) return false;
    set.delete(socket);
    if (set.size === 0) {
      this.sockets.delete(userId);
      return true;
    }
    return false;
  }

  deliver(recipients: string[] | "all", event: ServerEvent): void {
    const data = JSON.stringify(event);
    const targets =
      recipients === "all"
        ? this.sockets.values()
        : recipients.map((id) => this.sockets.get(id)).filter((s) => s !== undefined);
    for (const set of targets) {
      for (const socket of set) {
        if (socket.readyState === socket.OPEN) socket.send(data);
      }
    }
  }

  onlineUserIds(): string[] {
    return [...this.sockets.keys()];
  }

  isOnline(userId: string): boolean {
    return (this.sockets.get(userId)?.size ?? 0) > 0;
  }

  /**
   * Protocol-level pings every 30s; sockets that miss a round trip are
   * terminated so dead connections (dropped networks, Cloud Run timeouts)
   * don't accumulate.
   */
  startHeartbeat(intervalMs = 30_000): () => void {
    const timer = setInterval(() => {
      for (const set of this.sockets.values()) {
        for (const socket of set) {
          if (socket.isAlive === false) {
            socket.terminate();
            continue;
          }
          socket.isAlive = false;
          socket.ping();
        }
      }
    }, intervalMs);
    timer.unref();
    return () => clearInterval(timer);
  }
}

export const hub = new Hub();
