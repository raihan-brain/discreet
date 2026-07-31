import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import { verifyAccessToken } from "../lib/tokens.js";
import { ApiError } from "../lib/errors.js";
import { clientEventSchema } from "../schemas.js";
import type { ServerEvent } from "../events.js";
import { markRead, sendMessage } from "../services/messages.js";
import { memberIds, contactIds } from "../services/chats.js";
import { hub } from "./hub.js";
import { publish } from "./pubsub.js";

function send(socket: WebSocket, event: ServerEvent): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
}

export async function wsRoutes(app: FastifyInstance): Promise<void> {
  app.get("/ws", { websocket: true }, async (socket, req) => {
    // Browsers can't set headers on WS upgrades, so the access token arrives
    // as a query param. Fine over WSS for v1 (see ADR-002 §1).
    const token = (req.query as { token?: string }).token;
    const userId = token ? await verifyAccessToken(token) : null;
    if (!userId) {
      socket.close(4401, "unauthorized");
      return;
    }

    const contacts = await contactIds(userId);
    if (hub.add(userId, socket)) {
      publish({ recipients: contacts, event: { type: "presence", userId, online: true } });
    }
    send(socket, {
      type: "ready",
      onlineUserIds: hub.onlineUserIds().filter((id) => contacts.includes(id)),
    });

    socket.on("message", async (raw) => {
      let event;
      try {
        event = clientEventSchema.parse(JSON.parse(raw.toString()));
      } catch {
        send(socket, { type: "error", message: "malformed event" });
        return;
      }
      try {
        switch (event.type) {
          case "ping":
            send(socket, { type: "pong" });
            break;
          case "message.send": {
            const { message } = await sendMessage(
              userId,
              event.chatId,
              event.clientMsgId,
              event.content,
              event.contentType,
              event.attachmentId,
            );
            send(socket, { type: "message.ack", clientMsgId: event.clientMsgId, message });
            break;
          }
          case "read":
            await markRead(userId, event.chatId, event.lastReadMessageId);
            break;
          case "typing": {
            // Ephemeral — fan out to the other members, never persisted.
            const ids = await memberIds(event.chatId);
            if (ids.includes(userId)) {
              publish({
                recipients: ids.filter((id) => id !== userId),
                event: { type: "typing", chatId: event.chatId, userId },
              });
            }
            break;
          }
        }
      } catch (err) {
        req.log.error(err);
        send(socket, {
          type: "error",
          message: err instanceof ApiError ? err.message : "internal error",
        });
      }
    });

    socket.on("close", async () => {
      if (hub.remove(userId, socket)) {
        publish({ recipients: await contactIds(userId), event: { type: "presence", userId, online: false } });
      }
    });
  });
}
