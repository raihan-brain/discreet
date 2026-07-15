# The Backend, Explained Like You're New To It

Hi! You do frontend. This file explains the backend (`server/`) with zero
assumed knowledge, using lots of simple pictures and comparisons. No shame —
everybody starts somewhere. Read top to bottom; each part builds on the last.

---

## 1. What even *is* a backend?

Your frontend (the Vue app) is like the **dining room** of a restaurant: pretty,
where the customer sits. The backend is the **kitchen**: the customer never
goes in there, but it's where the real work happens — cooking food (data),
keeping the fridge (database), and shouting orders between cooks.

The frontend can't be trusted with important stuff. Anyone can open their
browser's dev tools and lie to it ("pretend I'm the admin!"). So the **backend
is the bouncer and the source of truth.** It checks who you are, decides what
you're allowed to do, and it's the only thing that can actually touch the
database.

Our backend has **one job**: receive requests ("send this message", "log me
in", "delete that"), check they're allowed, save/read data, and reply.

```
  Vue app  ──── "please send this message" ───►  Backend  ───►  Database
 (browser)  ◄─── "ok, done, here it is"    ────  (kitchen)  ◄───  (fridge)
```

---

## 2. The three big helpers (Postgres, Redis, Node)

The backend leans on three separate programs. Think of them as three coworkers:

| Coworker | Real name | Their job | Simple picture |
|---|---|---|---|
| **The Librarian** | **PostgreSQL** (a database) | Remembers everything *forever* — users, messages, spaces | A giant filing cabinet that never forgets |
| **The Megaphone** | **Redis** | Shouts short-lived messages between servers *right now* | A walkie-talkie; says things out loud, remembers nothing |
| **The Chef** | **Node.js** (runs our code) | Runs our actual TypeScript program | The cook who reads the recipes and does the work |

- **Postgres** = permanent memory. If it forgets, data is *gone*.
- **Redis** = temporary shouting. If it forgets, nobody cares (more on why later).
- **Node** = the thing that runs `server/src`, our code.

Postgres and Redis run inside **Docker** (think: little pre-packaged boxes so you
don't have to install them by hand). That's what `docker compose up` starts.

---

## 3. How the code is organized (the `src/` folder)

Our code is split into folders by *what each file is responsible for*. This is
the single most important idea — once you see the layers, everything clicks.

Imagine ordering food. Your order passes through people in a line:

```
  Request comes in
        │
        ▼
   ┌─────────┐   "Is this even a real request? Right shape?"
   │ ROUTES  │   ── the waiter: takes your order, checks it makes sense
   └────┬────┘
        │
        ▼
   ┌──────────┐  "Do the actual work + the rules"
   │ SERVICES │  ── the chef: cooks the meal, knows all the recipes
   └────┬─────┘
        │
        ▼
   ┌─────────┐   "Save it / fetch it"
   │   DB    │   ── the fridge: the chef reaches in for ingredients
   └─────────┘
```

Here's every folder in `server/src`, in plain words:

| Folder / file | Nickname | What it does |
|---|---|---|
| `index.ts` | **The ignition key** | The very first file that runs. Starts everything. |
| `app.ts` | **The reception desk** | Wires all the routes together, sets up security rules |
| `config.ts` | **The settings dial** | Reads settings (which database? which port?) from the environment |
| `db.ts` | **The phone line to the Librarian** | How we talk to Postgres |
| `routes/` | **The waiters** | One file per topic (auth, chats, spaces…). Receives requests. |
| `services/` | **The chefs** | The real logic and rules live here |
| `schemas.ts` | **The bouncer's checklist** | Describes what a valid request looks like |
| `ws/` | **The live phone-call system** | Real-time stuff (instant messages) — explained in §8 |
| `lib/` | **The toolbox** | Small reusable helpers (passwords, tokens, file storage) |
| `plugins/auth.ts` | **The ID checker** | "Show me your wristband" — verifies who you are |
| `types.ts` | **The shape dictionary** | Defines what a "Message" or "Space" looks like in code |
| `events.ts` | **The list of announcements** | Names of the live updates we can shout (e.g. "new message!") |
| `migrations/` | **The renovation plans** | Instructions to build/change the database shape (§6) |

**The golden rule:** a request flows **routes → services → db**. Routes are
thin (just "take the order"), services are thick (all the thinking), db is
dumb (just save/fetch). If you remember only one thing, remember this arrow:

> 🧾 **routes → 👨‍🍳 services → 🗄️ database**

---

## 4. The database connection (how we talk to the Librarian)

The database is a *separate program*. To talk to it, our code opens a
"connection" — like a phone call to the library.

But here's a clever bit. Opening a phone call is **slow**. If we hung up and
redialed for every single request, it'd be sluggish. So instead we keep a
small bunch of phone lines open all the time and reuse them. That bunch is
called a **connection pool**.

This is the *entire* file `src/db.ts`:

```ts
export const pool = new pg.Pool({
  connectionString: config.databaseUrl,  // "where does the library live?"
  max: 10,                               // "keep up to 10 phone lines open"
});
```

- `connectionString` is an address that says *where* the database is, *who*
  we are, and the *password*. It looks like:
  `postgres://chat:chat@localhost:5432/chat`
  = "connect as user `chat`, password `chat`, to the machine `localhost` on
  door number `5432`, and open the filing cabinet named `chat`."
- `max: 10` = at most 10 open phone lines shared by everyone. Plenty for a
  family app.

We never write that address in the code directly. It comes from a **setting**
(see §5), so we can point at a different database in testing vs. real life
without changing code.

Then, whenever a service needs data, it uses the `query` helper:

```ts
// "Hey Librarian, find the user whose id is this number"
const result = await query("select * from users where id = $1", [userId]);
```

The `$1` is a **fill-in-the-blank**. We never glue the user's input straight
into the sentence — that's the #1 way hackers break in ("SQL injection").
Instead we say "here's a blank `$1`, and *separately*, here's the value to put
in it." Postgres keeps them apart safely. (Frontend analogy: like using a
templated component prop instead of `innerHTML = userInput`.)

### Transactions: "all of it, or none of it"

Sometimes we must do several database changes that **must all succeed
together**. Example: redeeming an invite code = (1) create the account AND (2)
mark the code used. If step 2 failed, we must *undo* step 1 — otherwise we'd
have an account created from a code that still looks unused.

That "all or nothing" wrapper is a **transaction**, and it's the
`withTransaction` helper in `db.ts`:

```
begin        ← "start holding my breath"
  ...do several changes...
commit       ← "everything worked — make it permanent"
   (or)
rollback     ← "something broke — pretend none of this happened"
```

Like a shopping cart: nothing actually charges your card until you hit
"checkout" (`commit`). If checkout fails, the whole cart is discarded.

---

## 5. Settings & secrets (`config.ts` and `.env`)

The backend needs to know things that **change depending on where it runs**:
which database, which port, what the secret signing key is. Hard-coding those
would be bad (especially secrets — you'd never want a password sitting in the
code).

So those live in a file called **`.env`** (short for "environment"). It's just
a list of `NAME=value` lines:

```
DATABASE_URL=postgres://chat:chat@localhost:5432/chat
REDIS_URL=redis://127.0.0.1:6380
JWT_SECRET=dev-secret-change-me
PORT=8787
```

`config.ts` reads these and hands them to the rest of the code. Think of `.env`
as the **knobs on the outside of the machine** — you can change them without
opening the machine up. The real (secret) `.env` is never shared; we ship a
safe `.env.example` showing the *shape* so others know which knobs exist.

> 🔑 Rule of thumb: anything secret or environment-specific → goes in `.env`,
> read through `config.ts`, **never** typed directly into the code.

---

## 6. How the database gets its shape (migrations)

A fresh Postgres is an *empty* filing cabinet. Something has to build the
drawers: a "users" drawer, a "messages" drawer, etc. Those build instructions
are **migrations** — the `.sql` files in `migrations/`.

```
migrations/
  001_init.sql            ← create the first drawers (users, messages, chats…)
  002_message_search.sql  ← add fast search
  003_hard_delete.sql     ← change how delete works
  004_e2ee.sql            ← add encryption key storage
  005_attachments.sql     ← add image storage
  006_spaces.sql          ← add spaces (Discord-like servers)
```

They're **numbered** and run **in order**, like chapters. Each one is a change
you make *once*. The backend keeps a little checklist (a table called
`schema_migrations`) of which chapters it has already done, so it never repeats
one. That logic lives in `src/migrate.ts`.

The magic line is in `index.ts`:

```ts
await migrate();   // ← before doing anything else, make sure the DB is up to date
```

So every time the server starts, it first checks "are all the drawers built?"
and builds any new ones. You never run database setup by hand.

> Frontend analogy: migrations are like versioned DB "diffs". `001` is the
> first commit, each new file is the next commit. Running them replays history
> up to today.

---

## 7. What happens when the server starts (`index.ts`)

`index.ts` is the ignition key. Reading it top to bottom tells you the whole
startup story:

```ts
await migrate();                    // 1. build/update the database drawers
const app = await buildApp();       // 2. set up the reception desk + all routes
const stopPubSub = await startPubSub(...);  // 3. plug in the Redis megaphone
const stopHeartbeat = hub.startHeartbeat(); // 4. start checking live callers are alive
await app.listen({ port, host });   // 5. open the doors — start accepting requests
```

There's also a **shutdown** part. When the server is asked to stop, it politely
closes the phone lines and doors instead of just vanishing (so nobody's request
gets chopped in half). That's the `shutdown` function.

`app.ts` (step 2) is where every waiter gets hired:

```ts
await app.register(authRoutes, { prefix: "/auth" });   // login/register live under /auth
await app.register(chatRoutes);                        // chats & messages
await app.register(spaceRoutes);                        // spaces & channels
// ...and so on
```

`prefix: "/auth"` means "every URL in this file starts with `/auth`", so
`login` becomes `/auth/login`. Like a folder for URLs.

---

## 8. Two ways the frontend talks to the backend

This is a big one, and it's genuinely the coolest part of a chat app.

### Way #1: REST (asking one question, getting one answer)

Most things are a simple **ask → answer**. You send an HTTP request, you get a
reply, done. Like texting a question and getting one reply back.

```
Frontend: POST /auth/login   { email, password }
Backend:  200 OK             { user, tokens }        ← one question, one answer
```

These are the `routes/` files. `GET` = "give me something", `POST` = "make
something new", `PATCH` = "change something", `DELETE` = "remove something".

### Way #2: WebSocket (a phone call that stays open)

But chat needs to feel **instant**. If Alice sends a message, Bob should see it
*immediately* — the backend must be able to reach *out* to Bob without Bob
asking. REST can't do that (the frontend always has to ask first).

So we also use a **WebSocket**: instead of hanging up after each question, the
phone line **stays open** in both directions. Now the backend can shout "new
message!" down the line any time, and the frontend hears it instantly.

```
REST      = walkie-talkie: press, talk, release, wait for reply
WebSocket = open phone call: both sides can talk whenever, line stays live
```

The WebSocket code lives in `src/ws/`:

- **`hub.ts`** — the **switchboard**. It keeps a list of everyone currently on a
  live call ("Bob's phone is on line 3"). When we need to reach Bob, the hub
  knows which line he's on. If someone's phone goes dead (laptop sleeps), the
  hub notices via a regular "you still there?" ping (the *heartbeat*) and hangs
  up their dead line.
- **`handler.ts`** — decides what to do when a message comes *in* over the
  socket (e.g. "user is typing", "send this message").
- **`pubsub.ts`** — the Redis megaphone. Explained next, because it's the part
  people find most confusing.

---

## 9. Redis and "routing" — the part you asked about 🔊

Here's the puzzle Redis solves. Imagine our app gets popular and we run **two
copies of the backend** at once to handle the load (very normal). Now:

- Alice's phone happens to be connected to **Backend Copy #1**.
- Bob's phone happens to be connected to **Backend Copy #2**.

Alice sends a message. It arrives at Copy #1. Copy #1 needs to deliver it to
Bob… but **Bob isn't connected to Copy #1** — he's over on Copy #2! Copy #1 has
no phone line to Bob. Uh oh.

```
   Alice ── line ──►  Backend #1        Backend #2  ◄── line ── Bob
                          │                  ▲
                          │   "how do I      │
                          └─── reach Bob? ───┘   ← they can't see each other's phones
```

**Redis is the megaphone in the middle that both copies can hear.** Copy #1
doesn't try to find Bob itself. Instead it **shouts into the megaphone**:
"Hey, anyone connected to Bob — here's a message for him!" *Every* backend copy
hears the shout. Copy #2 goes "oh, Bob's on my line 3!" and delivers it.

```
  Backend #1 ──shout──►  📢 REDIS  ──heard by──►  Backend #2 ──► delivers to Bob
                          (megaphone)
```

This shouting pattern has a fancy name: **publish/subscribe** ("pub/sub").
- **Publish** = shout into the megaphone.
- **Subscribe** = listen to the megaphone.

That's the "routing" — Redis routes a message to whichever backend copy has the
right person, *without* Copy #1 needing to know where anybody is.

**Why it's OK that Redis forgets everything:** the megaphone doesn't need to
remember the shout afterward. The message is *already safely saved in Postgres*
(the Librarian). Redis is only for the "deliver it live, right now" part. If
Redis blinked out, nothing is lost — people just briefly stop getting instant
updates, and catch up the next time they refresh. That's why we call Postgres
"permanent memory" and Redis "temporary shouting."

**The nice twist in our code** (`pubsub.ts`): if you're running just **one**
backend copy (like on your laptop), there's nobody else to shout to — so the
code skips Redis entirely and just delivers messages to itself directly, in
memory. Redis only becomes necessary when there are 2+ copies. That's why the
`REDIS_URL` setting is optional.

> One-line summary: **Redis lets multiple backend copies find and reach the
> right person, by shouting instead of knowing everyone's location.**

---

## 10. Following one real message end-to-end 🎬

Let's trace "Alice sends *hello*" through every layer. This ties it all
together.

```
1. 📱  Alice's Vue app sends "hello" over the open WebSocket line.

2. 🎧  ws/handler.ts hears it: "message.send: hello, for chat #42".

3. 🧑‍🍳 It calls services/messages.ts (the chef) → sendMessage().

4. 🛡️  The chef checks the rules: "Is Alice actually a member of chat #42?"
       (asks the database). If not → stop, "not allowed".

5. 🗄️  The chef saves "hello" into Postgres (permanent memory).
       It also handles a clever detail: if this exact message was already
       saved (a hiccup made Alice's app send twice), it does NOT save a
       duplicate.

6. 📢  The chef shouts into Redis: "new message in chat #42 for these people:
       [Alice, Bob]".

7. 🎧  Every backend copy hears the shout, looks at its own switchboard (hub.ts),
       and delivers "hello" down the live line to anyone from that list who's
       currently connected.

8. 📱  Bob's Vue app receives "hello" instantly and pops it on screen.
       Alice's app gets a little "delivered ✓" confirmation too.
```

Every arrow you saw — routes/handler → service → database → Redis → back out —
is the whole backend in miniature. Everything else is just variations on this.

---

## 11. Keeping people out of things they shouldn't see (auth)

Two quick ideas, because security is most of what a backend *worries* about:

**"Who are you?" (authentication).** When you log in, the backend gives your
app a **wristband** — a signed token (a "JWT"). It's signed with the secret key
from `.env`, so it can't be faked (like a hologram sticker). On every later
request, your app shows the wristband, and `plugins/auth.ts` checks it's real.
No valid wristband → the request is rejected before it even reaches a chef.

**"Are you allowed to do *this*?" (authorization).** Being logged in isn't
enough. Can you delete *this* message? Only if you wrote it. Can you kick
someone from a space? Only if you're an admin. Those checks live inside the
**services** (the chefs), right next to the action — because that's the one
place that *must* be true no matter how the request arrived.

> Why not check in the frontend? Because anyone can edit the frontend in their
> browser. The frontend hiding a "delete" button is a *convenience*; the
> backend refusing the delete is the *actual rule*.

---

## 12. Cheat sheet — "where do I look when…"

| I want to understand… | Open this |
|---|---|
| What happens on startup | `src/index.ts` |
| Which URLs exist / what they accept | `src/routes/*.ts` + `src/schemas.ts` |
| The actual rules & logic for a feature | `src/services/*.ts` |
| How we talk to the database | `src/db.ts` |
| The database's shape / drawers | `migrations/*.sql` |
| Real-time / instant messages | `src/ws/` |
| How multiple servers stay in sync | `src/ws/pubsub.ts` (Redis) |
| Login, wristbands, passwords | `src/plugins/auth.ts`, `src/lib/` |
| Settings & secrets | `.env` + `src/config.ts` |
| What shapes data has | `src/types.ts` |

### The 6 words to remember

1. **Postgres** = permanent memory (never forgets).
2. **Redis** = temporary megaphone (shouts, then forgets).
3. **Routes** = the waiters (take requests).
4. **Services** = the chefs (do the work + enforce rules).
5. **Migrations** = build the database's drawers, in order.
6. **WebSocket** = an always-open phone line for instant updates.

That's the whole backend. You now know more than "I only do frontend" — welcome
to the kitchen. 👨‍🍳
