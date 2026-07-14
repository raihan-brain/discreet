// End-to-end smoke test against a RUNNING server (default http://localhost:8080).
// Exercises the full flow: invites → register → login → refresh rotation →
// DM idempotency → WebSocket delivery → idempotent sends → unread counts.
// Usage: npm run smoke   (server must be up; DB reachable for invite bootstrap)
import { pool } from "../src/db.js";
import { generateInviteCode } from "../src/routes/admin.js";

const BASE = process.env.SMOKE_BASE_URL ?? "http://127.0.0.1:8787";
const WS_BASE = BASE.replace(/^http/, "ws");
const run = Date.now();

let passed = 0;
function ok(name: string, cond: unknown): void {
  if (!cond) throw new Error(`FAIL: ${name}`);
  passed += 1;
  console.log(`  ok - ${name}`);
}

async function req(
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; data: any }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

async function dbInvite(grantsAdmin: boolean): Promise<string> {
  const code = generateInviteCode();
  await pool.query("insert into invites (code, grants_admin) values ($1, $2)", [
    code,
    grantsAdmin,
  ]);
  return code;
}

class WsClient {
  private ws: WebSocket;
  private queue: any[] = [];
  private waiters: Array<(e: any) => void> = [];

  constructor(token: string) {
    this.ws = new WebSocket(`${WS_BASE}/ws?token=${encodeURIComponent(token)}`);
    this.ws.onmessage = (m) => {
      const event = JSON.parse(m.data as string);
      const waiter = this.waiters.shift();
      if (waiter) waiter(event);
      else this.queue.push(event);
    };
  }

  next(timeoutMs = 4000): Promise<any> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const waiter = (e: any) => {
        clearTimeout(t);
        resolve(e);
      };
      // Deregister on timeout, or a stale waiter would swallow the next event.
      const t = setTimeout(() => {
        const i = this.waiters.indexOf(waiter);
        if (i !== -1) this.waiters.splice(i, 1);
        reject(new Error("ws event timeout"));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  async nextOfType(type: string): Promise<any> {
    for (let i = 0; i < 10; i++) {
      const e = await this.next();
      if (e.type === type) return e;
    }
    throw new Error(`never received ${type}`);
  }

  send(event: unknown): void {
    this.ws.send(JSON.stringify(event));
  }

  idle(ms: number): Promise<any | null> {
    return this.next(ms).catch(() => null);
  }

  close(): void {
    this.ws.close();
  }

  waitOpen(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve();
      this.ws.onclose = (e) => reject(new Error(`ws closed: ${e.code}`));
    });
  }

  waitClose(): Promise<number> {
    return new Promise((resolve) => {
      this.ws.onclose = (e) => resolve(e.code);
    });
  }
}

async function main(): Promise<void> {
  console.log(`smoke test against ${BASE}`);

  const health = await req("GET", "/healthz");
  ok("healthz", health.status === 200 && health.data.ok === true);

  // -- registration via invites ------------------------------------------
  const adminInvite = await dbInvite(true);
  const alice = await req("POST", "/auth/register", {
    inviteCode: adminInvite,
    email: `alice+${run}@example.com`,
    password: "correct horse battery staple",
    displayName: "Alice",
  });
  ok("admin registers via invite", alice.status === 201 && alice.data.user.isAdmin);

  const badCode = await req("POST", "/auth/register", {
    inviteCode: "definitely-not-a-code",
    email: `mallory+${run}@example.com`,
    password: "password123",
    displayName: "Mallory",
  });
  ok("bogus invite rejected", badCode.status === 400);

  const inviteRes = await req(
    "POST",
    "/admin/invites",
    {},
    alice.data.accessToken,
  );
  ok("admin mints invite via API", inviteRes.status === 201 && inviteRes.data.code);

  const bob = await req("POST", "/auth/register", {
    inviteCode: inviteRes.data.code,
    email: `bob+${run}@example.com`,
    password: "hunter2hunter2",
    displayName: "Bob",
  });
  ok("bob registers via minted invite", bob.status === 201 && !bob.data.user.isAdmin);

  const reused = await req("POST", "/auth/register", {
    inviteCode: inviteRes.data.code,
    email: `eve+${run}@example.com`,
    password: "password123",
    displayName: "Eve",
  });
  ok("used invite cannot be reused", reused.status === 400);

  const adminAsBob = await req("POST", "/admin/invites", {}, bob.data.accessToken);
  ok("non-admin cannot mint invites", adminAsBob.status === 403);

  // -- login + refresh rotation ------------------------------------------
  const login = await req("POST", "/auth/login", {
    email: `bob+${run}@example.com`,
    password: "hunter2hunter2",
  });
  ok("bob logs in", login.status === 200);

  const refreshed = await req("POST", "/auth/refresh", {
    refreshToken: login.data.refreshToken,
  });
  ok("refresh issues new pair", refreshed.status === 200 && refreshed.data.accessToken);

  const replay = await req("POST", "/auth/refresh", {
    refreshToken: login.data.refreshToken,
  });
  ok("rotated refresh token is dead", replay.status === 401);

  const aliceToken: string = alice.data.accessToken;
  const bobToken: string = refreshed.data.accessToken;

  // -- chats ---------------------------------------------------------------
  const dm = await req(
    "POST",
    "/chats",
    { type: "dm", userId: bob.data.user.id },
    aliceToken,
  );
  ok("dm created", dm.status === 201);
  const dmAgain = await req(
    "POST",
    "/chats",
    { type: "dm", userId: bob.data.user.id },
    aliceToken,
  );
  ok(
    "dm is idempotent",
    dmAgain.status === 200 && dmAgain.data.chat.id === dm.data.chat.id,
  );
  const chatId: string = dm.data.chat.id;

  // -- websocket delivery ---------------------------------------------------
  const badWs = new WsClient("not-a-token");
  ok("ws rejects bad token", (await badWs.waitClose()) === 4401);

  const wsAlice = new WsClient(aliceToken);
  const wsBob = new WsClient(bobToken);
  await Promise.all([wsAlice.waitOpen(), wsBob.waitOpen()]);
  const readyA = await wsAlice.nextOfType("ready");
  await wsBob.nextOfType("ready");
  ok("ws ready with presence snapshot", Array.isArray(readyA.onlineUserIds));

  const clientMsgId = crypto.randomUUID();
  wsAlice.send({ type: "message.send", chatId, clientMsgId, content: "hello bob!" });
  const ack = await wsAlice.nextOfType("message.ack");
  ok("sender gets ack", ack.clientMsgId === clientMsgId && ack.message.id > 0);
  const delivered = await wsBob.nextOfType("message.new");
  ok("recipient gets message in real time", delivered.message.content === "hello bob!");

  // duplicate send (same clientMsgId) must not create a second message
  const dup = await req(
    "POST",
    `/chats/${chatId}/messages`,
    { clientMsgId, content: "hello bob!" },
    aliceToken,
  );
  ok(
    "duplicate send is deduped",
    dup.status === 200 && dup.data.message.id === ack.message.id,
  );
  ok("no duplicate delivery to recipient", (await wsBob.idle(700)) === null);

  // -- membership enforcement ----------------------------------------------
  const eveInvite = await dbInvite(false);
  const eve = await req("POST", "/auth/register", {
    inviteCode: eveInvite,
    email: `eve2+${run}@example.com`,
    password: "password123",
    displayName: "Eve",
  });
  const intrusion = await req(
    "GET",
    `/chats/${chatId}/messages`,
    undefined,
    eve.data.accessToken,
  );
  ok("non-member cannot read messages", intrusion.status === 403);

  // -- unread counts + read state -------------------------------------------
  const bobChats = await req("GET", "/chats", undefined, bobToken);
  const bobDm = bobChats.data.chats.find((c: any) => c.id === chatId);
  ok("bob sees 1 unread", bobDm.unreadCount === 1);
  await req(
    "POST",
    `/chats/${chatId}/read`,
    { lastReadMessageId: ack.message.id },
    bobToken,
  );
  const bobChats2 = await req("GET", "/chats", undefined, bobToken);
  ok(
    "read clears unread",
    bobChats2.data.chats.find((c: any) => c.id === chatId).unreadCount === 0,
  );

  // -- read receipts (broadcast by the read above) ----------------------------
  const readEvt = await wsAlice.nextOfType("read");
  ok(
    "read receipt broadcast",
    readEvt.userId === bob.data.user.id &&
      readEvt.lastReadMessageId === ack.message.id,
  );
  await wsBob.nextOfType("read"); // bob's own receipt echo — drain it
  const aliceChats = await req("GET", "/chats", undefined, aliceToken);
  const aliceDm = aliceChats.data.chats.find((c: any) => c.id === chatId);
  ok(
    "memberReads exposed on chat",
    aliceDm.memberReads[bob.data.user.id] === ack.message.id,
  );

  // -- reconnect sync (since=) ----------------------------------------------
  const since = await req(
    "GET",
    `/chats/${chatId}/messages?since=0`,
    undefined,
    bobToken,
  );
  ok(
    "since= returns history",
    since.data.messages.some((m: any) => m.id === ack.message.id),
  );

  // -- typing indicator -------------------------------------------------------
  wsAlice.send({ type: "typing", chatId });
  const typing = await wsBob.nextOfType("typing");
  ok("typing indicator delivered", typing.userId === alice.data.user.id);
  ok("typing not echoed to sender", (await wsAlice.idle(500)) === null);

  // -- search -----------------------------------------------------------------
  const found = await req("GET", "/search?q=hello", undefined, bobToken);
  ok(
    "search finds message",
    found.data.messages.some((m: any) => m.id === ack.message.id),
  );
  const notFound = await req("GET", "/search?q=hello", undefined, eve.data.accessToken);
  ok("search is membership-scoped", notFound.data.messages.length === 0);

  // -- around= (jump to message) ----------------------------------------------
  const around = await req(
    "GET",
    `/chats/${chatId}/messages?around=${ack.message.id}&limit=50`,
    undefined,
    bobToken,
  );
  ok(
    "around= returns window containing target",
    around.data.messages.some((m: any) => m.id === ack.message.id),
  );

  // -- edit ---------------------------------------------------------------------
  const edited = await req(
    "PATCH",
    `/chats/${chatId}/messages/${ack.message.id}`,
    { content: "hello bob! (edited)" },
    aliceToken,
  );
  ok("author can edit", edited.status === 200 && edited.data.message.editedAt !== null);
  const editEvt = await wsBob.nextOfType("message.updated");
  ok("edit broadcast in real time", editEvt.message.content === "hello bob! (edited)");
  await wsAlice.nextOfType("message.updated"); // sender gets it too
  const bobEdit = await req(
    "PATCH",
    `/chats/${chatId}/messages/${ack.message.id}`,
    { content: "hax" },
    bobToken,
  );
  ok("non-author cannot edit", bobEdit.status === 404);

  // -- delete (hard, privacy) ----------------------------------------------------
  const bobDel = await req(
    "DELETE",
    `/chats/${chatId}/messages/${ack.message.id}`,
    undefined,
    bobToken,
  );
  ok("non-author cannot delete", bobDel.status === 404);
  const del = await req(
    "DELETE",
    `/chats/${chatId}/messages/${ack.message.id}`,
    undefined,
    aliceToken,
  );
  ok("author can hard-delete", del.status === 200 && del.data.ok === true);
  const delEvt = await wsBob.nextOfType("message.deleted");
  ok("delete broadcast in real time", delEvt.messageId === ack.message.id);
  const afterDel = await req(
    "GET",
    `/chats/${chatId}/messages?since=0`,
    undefined,
    bobToken,
  );
  ok(
    "message row is gone from history",
    !afterDel.data.messages.some((m: any) => m.id === ack.message.id),
  );
  const searchDeleted = await req("GET", "/search?q=edited", undefined, bobToken);
  ok(
    "deleted content is unsearchable",
    !searchDeleted.data.messages.some((m: any) => m.id === ack.message.id),
  );

  wsAlice.close();
  wsBob.close();
  console.log(`\nPASS — ${passed} checks`);
}

main()
  .then(() => pool.end())
  .catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
