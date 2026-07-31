// End-to-end smoke test against a RUNNING server (default http://localhost:8080).
// Exercises the full flow: invites → register → login → refresh rotation →
// DM idempotency → WebSocket delivery → idempotent sends → unread counts.
// Usage: npm run smoke   (server must be up; DB reachable for invite bootstrap)
import { createHash, type webcrypto } from "node:crypto";
import { pool } from "../src/db.js";
import { generateInviteCode } from "../src/routes/admin.js";

type CKey = webcrypto.CryptoKey;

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

  // -- CORS preflight -----------------------------------------------------
  // Node fetch ignores CORS, but browsers don't: if PUT/PATCH/DELETE aren't in
  // Access-Control-Allow-Methods, edit/delete/E2EE-key-upload silently fail in
  // the app. This guards that regression (it once shipped and broke delete).
  for (const method of ["PUT", "PATCH", "DELETE"]) {
    const pre = await fetch(`${BASE}/chats/x`, {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:5173",
        "access-control-request-method": method,
        "access-control-request-headers": "authorization,content-type",
      },
    });
    const allow = pre.headers.get("access-control-allow-methods") ?? "";
    ok(`CORS preflight allows ${method}`, allow.toUpperCase().includes(method));
  }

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

  // -- first-run setup is closed once an account exists -------------------
  // The positive path (claiming an empty instance) can't run here without
  // truncating users — it's covered by test/setup.test.ts. What matters at
  // runtime is that the route is inert on a populated DB.
  const setupStatus = await req("GET", "/auth/setup-status");
  ok(
    "setup-status reports setup complete",
    setupStatus.status === 200 &&
      setupStatus.data.needsSetup === false &&
      setupStatus.data.tokenRequired === undefined,
  );

  const lateSetup = await req("POST", "/auth/setup", {
    email: `usurper+${run}@example.com`,
    password: "password123",
    displayName: "Usurper",
  });
  ok("setup refused once an account exists", lateSetup.status === 409);

  // Admin belongs to the first-run account only: grantsAdmin is stripped from
  // the invite schema and hardcoded false, so asking for it changes nothing.
  // Asserted by reading the stored invite back rather than by registering a
  // user with it — /auth/register is rate-limited at 10/min, and smoke already
  // sits close enough to that ceiling that back-to-back runs would 429.
  const adminAttempt = await req(
    "POST",
    "/admin/invites",
    { grantsAdmin: true },
    alice.data.accessToken,
  );
  const listed = await req("GET", "/admin/invites", undefined, alice.data.accessToken);
  const stored = listed.data.invites?.find(
    (i: { code: string }) => i.code === adminAttempt.data.code,
  );
  ok(
    "invite cannot grant admin via the API",
    adminAttempt.status === 201 && stored && stored.grantsAdmin === false,
  );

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

  // -- password reset -----------------------------------------------------
  const forgotUnknown = await req("POST", "/auth/forgot-password", {
    email: `nobody+${run}@example.com`,
  });
  ok("forgot-password 200s for an unknown email (no enumeration)", forgotUnknown.status === 200);

  const forgotBob = await req("POST", "/auth/forgot-password", {
    email: `bob+${run}@example.com`,
  });
  ok("forgot-password accepted for a real account", forgotBob.status === 200);

  const resetRow = await pool.query<{
    reset_token_hash: string | null;
    reset_expires_at: Date | null;
  }>("select reset_token_hash, reset_expires_at from users where id = $1", [
    bob.data.user.id,
  ]);
  ok(
    "reset token issued and stored hashed",
    resetRow.rows[0]?.reset_token_hash != null &&
      (resetRow.rows[0]?.reset_expires_at as unknown as Date) > new Date(),
  );

  const badReset = await req("POST", "/auth/reset-password", {
    token: "not-a-real-token",
    newPassword: "irrelevant1",
  });
  ok("reset-password rejects an unknown token", badReset.status === 400);

  // Bootstrap a known plaintext token the same way the server does (only its
  // hash is ever persisted) so the real /auth/reset-password consumption path
  // can be exercised over HTTP — the same trick dbInvite() uses to seed test
  // state without needing to intercept an actual email.
  const resetToken = `smoke-reset-token-${run}`;
  await pool.query(
    `update users set reset_token_hash = $1, reset_expires_at = now() + interval '1 hour'
     where id = $2`,
    [createHash("sha256").update(resetToken).digest("hex"), bob.data.user.id],
  );

  const doReset = await req("POST", "/auth/reset-password", {
    token: resetToken,
    newPassword: "newhunter3hunter3",
  });
  ok("reset-password succeeds with a valid token", doReset.status === 200);

  const replayReset = await req("POST", "/auth/reset-password", {
    token: resetToken,
    newPassword: "anotherpassword1",
  });
  ok("reset token cannot be replayed", replayReset.status === 400);

  const oldPasswordLogin = await req("POST", "/auth/login", {
    email: `bob+${run}@example.com`,
    password: "hunter2hunter2",
  });
  ok("old password no longer works", oldPasswordLogin.status === 401);

  const newPasswordLogin = await req("POST", "/auth/login", {
    email: `bob+${run}@example.com`,
    password: "newhunter3hunter3",
  });
  ok("new password works", newPasswordLogin.status === 200);

  const preResetRefreshDead = await req("POST", "/auth/refresh", {
    refreshToken: refreshed.data.refreshToken,
  });
  ok("password reset revoked pre-existing sessions", preResetRefreshDead.status === 401);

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
  // Alice is also a chat member, so she gets her own message.new broadcast
  // in addition to the ack — drain it so later idle() checks aren't fooled.
  await wsAlice.nextOfType("message.new");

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

  // -- presence privacy: strangers must not see each other's online status --
  const wsEve = new WsClient(eve.data.accessToken);
  await wsEve.waitOpen();
  const readyEve = await wsEve.nextOfType("ready");
  ok(
    "stranger's ready snapshot excludes alice/bob (no shared chat)",
    !readyEve.onlineUserIds.includes(alice.data.user.id) &&
      !readyEve.onlineUserIds.includes(bob.data.user.id),
  );
  ok(
    "alice/bob get no presence event for a stranger's connection",
    (await wsAlice.idle(500)) === null && (await wsBob.idle(500)) === null,
  );
  wsEve.close();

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

  // -- end-to-end encryption ----------------------------------------------------
  // Real WebCrypto (Node ships it): mirrors the client's scheme exactly.
  const subtle = globalThis.crypto.subtle;
  const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;
  const AES = { name: "AES-GCM", length: 256 } as const;
  const b64 = (b: ArrayBuffer | Uint8Array) => Buffer.from(b as Uint8Array).toString("base64");
  const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
  const te = new TextEncoder();
  const td = new TextDecoder();

  async function wrapKey(password: string, salt: Uint8Array, iterations: number) {
    const material = await subtle.importKey("raw", te.encode(password), "PBKDF2", false, ["deriveKey"]);
    return subtle.deriveKey(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      material, AES, false, ["encrypt", "decrypt"],
    );
  }
  async function makeUserKeys(password: string) {
    const pair = await subtle.generateKey(ECDH, true, ["deriveKey"]);
    const publicKey = await subtle.exportKey("jwk", pair.publicKey);
    const privateKeyJwk = await subtle.exportKey("jwk", pair.privateKey);
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const wk = await wrapKey(password, salt, 310_000);
    const ct = await subtle.encrypt({ name: "AES-GCM", iv }, wk, te.encode(JSON.stringify(privateKeyJwk)));
    return {
      publicKey, privateKeyJwk,
      wrappedPrivateKey: { salt: b64(salt), iv: b64(iv), ciphertext: b64(ct), iterations: 310_000 },
    };
  }
  async function unwrapPriv(w: any, password: string) {
    const wk = await wrapKey(password, unb64(w.salt), w.iterations);
    const plain = await subtle.decrypt({ name: "AES-GCM", iv: unb64(w.iv) }, wk, unb64(w.ciphertext));
    return JSON.parse(td.decode(plain));
  }
  async function wrapChatKeyFor(pubJwk: any, chatKey: CKey) {
    const eph = await subtle.generateKey(ECDH, true, ["deriveKey"]);
    const pub = await subtle.importKey("jwk", pubJwk, ECDH, false, []);
    const shared = await subtle.deriveKey({ name: "ECDH", public: pub }, eph.privateKey, AES, false, ["encrypt"]);
    const raw = await subtle.exportKey("raw", chatKey);
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ct = await subtle.encrypt({ name: "AES-GCM", iv }, shared, raw);
    return { epk: await subtle.exportKey("jwk", eph.publicKey), iv: b64(iv), ciphertext: b64(ct) };
  }
  async function unwrapChat(w: any, privJwk: any) {
    const priv = await subtle.importKey("jwk", privJwk, ECDH, false, ["deriveKey"]);
    const epk = await subtle.importKey("jwk", w.epk, ECDH, false, []);
    const shared = await subtle.deriveKey({ name: "ECDH", public: epk }, priv, AES, false, ["decrypt"]);
    const raw = await subtle.decrypt({ name: "AES-GCM", iv: unb64(w.iv) }, shared, unb64(w.ciphertext));
    return subtle.importKey("raw", raw, AES, false, ["encrypt", "decrypt"]);
  }
  const encText = async (k: CKey, t: string) => {
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    return `${b64(iv)}.${b64(await subtle.encrypt({ name: "AES-GCM", iv }, k, te.encode(t)))}`;
  };
  const decText = async (k: CKey, p: string) => {
    const [iv, ct] = p.split(".");
    return td.decode(await subtle.decrypt({ name: "AES-GCM", iv: unb64(iv!) }, k, unb64(ct!)));
  };

  // key registration
  const aliceKeys = await makeUserKeys("correct horse battery staple");
  const putKeys = await req("PUT", "/me/keys",
    { publicKey: aliceKeys.publicKey, wrappedPrivateKey: aliceKeys.wrappedPrivateKey }, aliceToken);
  ok("e2ee keys registered", putKeys.status === 201);
  const dupKeys = await req("PUT", "/me/keys",
    { publicKey: aliceKeys.publicKey, wrappedPrivateKey: aliceKeys.wrappedPrivateKey }, aliceToken);
  ok("key registration is write-once", dupKeys.status === 409);

  const fetchedKeys = await req("GET", "/me/keys", undefined, aliceToken);
  const unlocked = await unwrapPriv(fetchedKeys.data.wrappedPrivateKey, "correct horse battery staple");
  ok("escrowed private key unlocks with password", unlocked.d === (aliceKeys.privateKeyJwk as any).d);
  let wrongPw = false;
  try { await unwrapPriv(fetchedKeys.data.wrappedPrivateKey, "wrong-password"); } catch { wrongPw = true; }
  ok("wrong password cannot unlock private key", wrongPw);

  const bobKeys = await makeUserKeys("hunter2hunter2");
  await req("PUT", "/me/keys",
    { publicKey: bobKeys.publicKey, wrappedPrivateKey: bobKeys.wrappedPrivateKey }, bobToken);
  const dir = await req("GET", "/users", undefined, bobToken);
  ok("directory exposes public keys",
    dir.data.users.find((u: any) => u.id === alice.data.user.id)?.publicKey?.x !== undefined);

  // encrypted chat creation (group, so it can't collide with the earlier DM)
  const secretKey = (await subtle.generateKey(AES, true, ["encrypt", "decrypt"])) as CKey;
  const badCoverage = await req("POST", "/chats", {
    type: "group", title: "bad", memberIds: [bob.data.user.id],
    encryptedKeys: [
      { userId: alice.data.user.id, encryptedKey: await wrapChatKeyFor(aliceKeys.publicKey, secretKey) },
      { userId: eve.data.user.id, encryptedKey: await wrapChatKeyFor(aliceKeys.publicKey, secretKey) },
    ],
  }, aliceToken);
  ok("encryptedKeys coverage is enforced", badCoverage.status === 400);

  const secretChat = await req("POST", "/chats", {
    type: "group", title: "secret plans", memberIds: [bob.data.user.id],
    encryptedKeys: [
      { userId: alice.data.user.id, encryptedKey: await wrapChatKeyFor(aliceKeys.publicKey, secretKey) },
      { userId: bob.data.user.id, encryptedKey: await wrapChatKeyFor(bobKeys.publicKey, secretKey) },
    ],
  }, aliceToken);
  ok("encrypted chat created",
    secretChat.status === 201 && secretChat.data.chat.isEncrypted && secretChat.data.chat.encryptedKey !== null);
  const chatCreatedEvt = await wsBob.nextOfType("chat.created");
  ok("recipient gets their own wrapped chat key",
    chatCreatedEvt.chat.isEncrypted && chatCreatedEvt.chat.encryptedKey !== null);

  // encrypted message round trip
  const plaintext = "the cake is a lie 🎂";
  const sent = await req("POST", `/chats/${secretChat.data.chat.id}/messages`, {
    clientMsgId: globalThis.crypto.randomUUID(),
    content: await encText(secretKey, plaintext),
    contentType: "application/x-e2ee",
  }, aliceToken);
  ok("encrypted message accepted", sent.status === 201);

  const encEvt = await wsBob.nextOfType("message.new");
  ok("relay carries ciphertext, not plaintext",
    encEvt.message.contentType === "application/x-e2ee" && !encEvt.message.content.includes("cake"));
  const bobChatKey = await unwrapChat(chatCreatedEvt.chat.encryptedKey, bobKeys.privateKeyJwk);
  ok("recipient decrypts with own private key",
    (await decText(bobChatKey, encEvt.message.content)) === plaintext);

  // the database itself only holds ciphertext
  const atRest = await pool.query(
    "select content, content_type from messages where id = $1", [sent.data.message.id]);
  ok("ciphertext at rest in Postgres",
    atRest.rows[0].content_type === "application/x-e2ee" && !atRest.rows[0].content.includes("cake"));

  // -- image attachments --------------------------------------------------------
  const uploadBytes = async (
    path: string,
    bytes: Uint8Array,
    token: string,
  ): Promise<{ status: number; data: any }> => {
    const res = await fetch(`${BASE}${path}`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream", authorization: `Bearer ${token}` },
      body: bytes,
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  const downloadBytes = async (path: string, token: string) => {
    const res = await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${token}` } });
    return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) };
  };
  const encBytes = async (k: CKey, data: Uint8Array): Promise<Uint8Array> => {
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, k, data));
    return new Uint8Array([...iv, ...ct]);
  };
  const decBytes = async (k: CKey, blob: Uint8Array): Promise<Uint8Array> =>
    new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: blob.subarray(0, 12) }, k, blob.subarray(12)));

  // A "screenshot": recognizable plaintext bytes so we can prove they never
  // appear on the wire or at rest in an encrypted chat.
  const secret = "TOP-SECRET-PIXELS";
  const imageBytes = new Uint8Array(2000);
  imageBytes.set(new TextEncoder().encode(secret), 0);
  const chatId2: string = secretChat.data.chat.id;

  // encrypted upload (client encrypts with the chat key first)
  const cipherBlob = await encBytes(secretKey, imageBytes);
  const up = await uploadBytes(
    `/chats/${chatId2}/attachments?mime=application/octet-stream&encrypted=1`,
    cipherBlob, aliceToken);
  ok("encrypted image uploads", up.status === 201 && typeof up.data.id === "string");

  // send the attachment message (encrypted descriptor)
  const descriptor = JSON.stringify({ mime: "image/png", width: 40, height: 50, name: "s.png" });
  const imgMsg = await req("POST", `/chats/${chatId2}/messages`, {
    clientMsgId: globalThis.crypto.randomUUID(),
    content: await encText(secretKey, descriptor),
    contentType: "application/x-e2ee-attachment",
    attachmentId: up.data.id,
  }, aliceToken);
  ok("attachment message accepted", imgMsg.status === 201 && imgMsg.data.message.attachmentId === up.data.id);
  const imgEvt = await wsBob.nextOfType("message.new");
  ok("recipient notified of image message", imgEvt.message.attachmentId === up.data.id);

  // recipient downloads + decrypts back to the original bytes
  const dl = await downloadBytes(`/attachments/${up.data.id}`, bobToken);
  ok("member downloads blob", dl.status === 200);
  ok("stored blob is ciphertext (secret pixels not present)",
    !Buffer.from(dl.bytes).toString("latin1").includes(secret));
  const recovered = await decBytes(secretKey, dl.bytes);
  ok("recipient decrypts image to original bytes",
    Buffer.from(recovered).toString("latin1").startsWith(secret));

  // the blob on disk is ciphertext too
  const keyRow = await pool.query(
    "select storage_key, encrypted from attachments where id = $1", [up.data.id]);
  ok("attachment row marked encrypted", keyRow.rows[0].encrypted === true);

  // access control: non-member cannot download
  const intruderDl = await downloadBytes(`/attachments/${up.data.id}`, eve.data.accessToken);
  ok("non-member cannot download attachment", intruderDl.status === 403);

  // plaintext-chat upload rejects non-image mime
  const badMime = await uploadBytes(
    `/chats/${chatId}/attachments?mime=application/pdf&encrypted=0`, imageBytes, aliceToken);
  ok("non-image mime rejected in plaintext chat", badMime.status === 415);

  // deleting the message hard-deletes the blob
  await req("DELETE", `/chats/${chatId2}/messages/${imgMsg.data.message.id}`, undefined, aliceToken);
  const afterDelDl = await downloadBytes(`/attachments/${up.data.id}`, aliceToken);
  ok("blob is gone after message delete", afterDelDl.status === 404);
  const attnGone = await pool.query("select 1 from attachments where id = $1", [up.data.id]);
  ok("attachment row removed after delete", attnGone.rowCount === 0);

  // -- spaces (guild-like grouping) ---------------------------------------------
  // Roles: owner > admin > member. Channel membership is materialized, so the
  // regular chat machinery (unread, fanout, permissions) must Just Work.
  const space = await req("POST", "/spaces", { name: "Family HQ" }, aliceToken);
  ok("space created with #general",
    space.status === 201 &&
      space.data.space.myRole === "owner" &&
      space.data.chat.title === "general" &&
      space.data.chat.spaceId === space.data.space.id);
  const spaceId: string = space.data.space.id;
  const generalId: string = space.data.chat.id;

  const bobBefore = await req("GET", `/chats/${generalId}/messages`, undefined, bobToken);
  ok("non-member cannot read channel", bobBefore.status === 403);

  const addBob = await req("POST", `/spaces/${spaceId}/members`,
    { userId: bob.data.user.id }, aliceToken);
  ok("owner adds member", addBob.status === 201);
  await wsBob.nextOfType("chat.created"); // bob receives the #general channel
  const bobSpaces = await req("GET", "/spaces", undefined, bobToken);
  ok("member sees space with role",
    bobSpaces.data.spaces.some((s: any) => s.id === spaceId && s.myRole === "member"));
  const bobChats3 = await req("GET", "/chats", undefined, bobToken);
  ok("membership materialized into channels",
    bobChats3.data.chats.some((c: any) => c.id === generalId && c.spaceId === spaceId));

  const bobChannel = await req("POST", `/spaces/${spaceId}/channels`,
    { name: "plots" }, bobToken);
  ok("member cannot create channels", bobChannel.status === 403);
  const bobAdds = await req("POST", `/spaces/${spaceId}/members`,
    { userId: eve.data.user.id }, bobToken);
  ok("member cannot add members", bobAdds.status === 403);

  const promote = await req("PATCH", `/spaces/${spaceId}/members/${bob.data.user.id}`,
    { role: "admin" }, aliceToken);
  ok("owner promotes member to admin", promote.status === 200);
  const nowAdmin = await req("POST", `/spaces/${spaceId}/channels`,
    { name: "plans" }, bobToken);
  ok("admin creates channel", nowAdmin.status === 201);
  const plansId: string = nowAdmin.data.chat.id;
  const aliceChats2 = await req("GET", "/chats", undefined, aliceToken);
  ok("existing members auto-join new channel",
    aliceChats2.data.chats.some((c: any) => c.id === plansId));

  // channel messages ride the normal real-time path
  await wsAlice.nextOfType("chat.created"); // alice's copy of #plans
  const chMsg = await req("POST", `/chats/${plansId}/messages`, {
    clientMsgId: globalThis.crypto.randomUUID(), content: "channel works",
  }, bobToken);
  ok("message in channel", chMsg.status === 201);
  const chEvt = await wsAlice.nextOfType("message.new");
  ok("channel message delivered in real time", chEvt.message.content === "channel works");

  const demoteByBob = await req("PATCH", `/spaces/${spaceId}/members/${alice.data.user.id}`,
    { role: "member" }, bobToken);
  ok("admin cannot change roles (owner only)", demoteByBob.status === 403);
  const ownerLeaves = await req("DELETE", `/spaces/${spaceId}/members/${alice.data.user.id}`,
    undefined, aliceToken);
  ok("owner cannot leave own space", ownerLeaves.status === 400);

  const removeBob = await req("DELETE", `/spaces/${spaceId}/members/${bob.data.user.id}`,
    undefined, aliceToken);
  ok("owner removes admin", removeBob.status === 200);
  const bobAfter = await req("GET", `/chats/${plansId}/messages`, undefined, bobToken);
  ok("removed member loses channel access", bobAfter.status === 403);

  const delChannel = await req("DELETE", `/spaces/${spaceId}/channels/${plansId}`,
    undefined, aliceToken);
  ok("admin deletes channel", delChannel.status === 200);
  const goneMsgs = await pool.query("select 1 from messages where chat_id = $1", [plansId]);
  ok("channel messages hard-deleted", goneMsgs.rowCount === 0);

  const delSpace = await req("DELETE", `/spaces/${spaceId}`, undefined, aliceToken);
  ok("owner deletes space", delSpace.status === 200);
  const generalGone = await pool.query("select 1 from chats where id = $1", [generalId]);
  ok("space channels cascade-deleted", generalGone.rowCount === 0);

  // -- friends (instant, mutual) + mutes (person-wide, duration presets) ------
  const bobId: string = bob.data.user.id;

  const addFriend = await req("POST", "/friends", { userId: bobId }, aliceToken);
  ok("friend added", addFriend.status === 201);
  await wsBob.nextOfType("friend.added");

  const aliceFriends = await req("GET", "/friends", undefined, aliceToken);
  ok("alice sees bob as a friend", aliceFriends.data.friends.some((f: any) => f.id === bobId));
  const bobFriends = await req("GET", "/friends", undefined, bobToken);
  ok(
    "friendship is symmetric — bob sees alice too",
    bobFriends.data.friends.some((f: any) => f.id === alice.data.user.id),
  );

  const dupeFriend = await req("POST", "/friends", { userId: bobId }, aliceToken);
  ok("duplicate friend add rejected", dupeFriend.status === 409);

  const mute1h = await req("POST", "/mutes", { userId: bobId, duration: "1h" }, aliceToken);
  const inAboutAnHour =
    mute1h.data.mute.expiresAt &&
    Math.abs(new Date(mute1h.data.mute.expiresAt).getTime() - (Date.now() + 3_600_000)) < 60_000;
  ok("mute for 1h sets an expiry ~1h out", mute1h.status === 201 && inAboutAnHour);
  await wsAlice.nextOfType("mute.updated");

  const mutesAfter1h = await req("GET", "/mutes", undefined, aliceToken);
  ok("muted list shows bob", mutesAfter1h.data.mutes.some((m: any) => m.userId === bobId));
  const friendsShowMuted = await req("GET", "/friends", undefined, aliceToken);
  ok(
    "friends list reflects mute state",
    friendsShowMuted.data.friends.find((f: any) => f.id === bobId)?.isMuted === true,
  );

  const muteForever = await req(
    "POST",
    "/mutes",
    { userId: bobId, duration: "forever" },
    aliceToken,
  );
  ok(
    "re-muting forever clears the expiry (indefinite)",
    muteForever.status === 201 && muteForever.data.mute.expiresAt === null,
  );

  const unmute = await req("DELETE", `/mutes/${bobId}`, undefined, aliceToken);
  ok("unmute succeeds", unmute.status === 200);
  await wsAlice.nextOfType("mute.removed");
  const mutesAfterUnmute = await req("GET", "/mutes", undefined, aliceToken);
  ok(
    "muted list no longer shows bob",
    !mutesAfterUnmute.data.mutes.some((m: any) => m.userId === bobId),
  );

  const removeFriend = await req("DELETE", `/friends/${bobId}`, undefined, aliceToken);
  ok("friend removed", removeFriend.status === 200);
  await wsBob.nextOfType("friend.removed");
  const removeAgain = await req("DELETE", `/friends/${bobId}`, undefined, aliceToken);
  ok("removing a non-friend 404s", removeAgain.status === 404);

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
