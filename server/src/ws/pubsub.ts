import { Redis } from "ioredis";
import { config } from "../config.js";
import type { BusEvent } from "../events.js";

const CHANNEL = "chat-events";

let publishImpl: (event: BusEvent) => void = () => {
  console.warn("publish called before startPubSub — event dropped");
};

export function publish(event: BusEvent): void {
  publishImpl(event);
}

/**
 * Wires the event bus. With REDIS_URL set, events flow through Redis pub/sub
 * so every instance delivers to its own sockets; without it, an in-process
 * bus (correct for a single instance). Returns a shutdown function.
 */
export async function startPubSub(
  onEvent: (event: BusEvent) => void,
): Promise<() => Promise<void>> {
  if (!config.redisUrl) {
    publishImpl = (event) => queueMicrotask(() => onEvent(event));
    return async () => {};
  }

  const pub = new Redis(config.redisUrl);
  const sub = new Redis(config.redisUrl);
  sub.on("message", (_channel: string, raw: string) => {
    try {
      onEvent(JSON.parse(raw) as BusEvent);
    } catch (err) {
      console.error("malformed bus event", err);
    }
  });
  await sub.subscribe(CHANNEL);
  publishImpl = (event) => {
    pub.publish(CHANNEL, JSON.stringify(event)).catch((err) => {
      console.error("redis publish failed", err);
    });
  };
  return async () => {
    await Promise.allSettled([pub.quit(), sub.quit()]);
  };
}
