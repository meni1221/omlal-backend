# OMLAL — Backend Architecture

**Status:** Phase 1 (frozen design) · **Contract:** `../INTEGRATION_CONTRACT.md` v1.0
**Runtime:** Node.js ≥ 20 · Express 4 · Socket.IO 4 · zod · TypeScript (CommonJS)
**Durability:** Supabase / PostgreSQL 15+ (schema in `migrations/`, reference in `DATABASE_SCHEMA.md`)

This document is normative for the backend implementation. Where it and
`INTEGRATION_CONTRACT.md` disagree, the contract wins and this document is a bug.

---

## 1. Design in one paragraph

OMLAL is a **single-writer, in-memory, realtime game server**. One Node process owns
the authoritative state of every live room; every mutation is serialized through a
pure game engine, assigned a monotonically increasing `version`, and fanned out as a
**per-recipient** `GameStateView`. PostgreSQL is a durable record and the security
boundary for the hidden `misery` score, not the live game loop. A match never waits on
the database; if Supabase is down the game keeps playing and persistence is degraded.

Why: 2–8 players, 45-second rounds, sub-100 ms fan-out, and a hard requirement that
`misery` never leaks. A single event-loop-authoritative process makes "one guess per
player, first write wins" and "one reveal per round" trivial to guarantee without
distributed locks.

---

## 2. Runtime topology

```
                       ┌──────────────────────────────────────────────┐
   Browser (RTL SPA)   │  Managed Node host (Render / Railway / Fly)  │
   localhost:5173      │                                              │
        │              │  ┌────────────────────────────────────────┐  │
        │ HTTPS/WSS    │  │  Node 20 process                       │  │
        ├─────────────►│  │                                        │  │
        │              │  │  Express 4 ── /api/*   (REST)          │  │
        │              │  │      │                                 │  │
        │              │  │  http.Server ── Socket.IO 4 (same port)│  │
        │              │  │      │                                 │  │
        │              │  │  ┌───▼─────────────────────────────┐   │  │
        │              │  │  │  src/rooms  RoomStore (memory)  │   │  │
        │              │  │  │  room ─┬─ players (join order)  │   │  │
        │              │  │  │        ├─ round (current)       │   │  │
        │              │  │  │        ├─ timers                │   │  │
        │              │  │  │        └─ version               │   │  │
        │              │  │  └───┬─────────────────────────────┘   │  │
        │              │  │      │                                 │  │
        │              │  │  src/game (pure rules + projection)    │  │
        │              │  └──────┬─────────────────────────────────┘  │
        │              │         │ service_role (server only)         │
        │              │  ┌──────▼──────────────┐   ┌──────────────┐  │
        │              │  │ Supabase Postgres   │   │ AI provider  │  │
        │              │  │ rooms/rounds/guesses│   │ (optional)   │  │
        │              │  │ cards (misery)      │   └──────────────┘  │
        │              │  └─────────────────────┘                     │
        │              └──────────────────────────────────────────────┘
```

Key properties:

- **One HTTP server, one port (4000).** Express and Socket.IO share `http.Server`;
  WebSocket upgrade happens on the same origin, so CORS/origin checks are uniform.
- **One authority per room.** All commands for a room execute on the event loop
  synchronously between `await` points; there is no per-room worker thread in v1.
- **No client ever talks to Postgres.** The browser holds an OMLAL guest token, not a
  Supabase JWT. `service_role` is server-only. `anon` can read exactly one thing:
  `public_cards` (id/text/category, never `misery`).
- **Deck is read-only at runtime.** `cards.json` is loaded and validated at boot;
  optional AI drafts land in `cards` only through the admin pipeline.

---

## 3. Module boundaries and ownership

| Path | Owner | Responsibility | May import |
| --- | --- | --- | --- |
| `src/config.ts` | Backend Architect | zod-validated env → frozen `Config` object | node, zod, dotenv |
| `src/app.ts` | Backend Architect | Express app factory: middleware, routers, error handler | config, api, auth |
| `src/index.ts` | Backend Architect | boot, `http.Server`, Socket.IO attach, graceful shutdown | config, app, realtime |
| `src/auth/**` | Backend Architect | HMAC guest tokens, bearer + socket middleware | config |
| `src/rooms/**` | Backend Architect | `RoomStore` interface + `InMemoryRoomStore` | game (types only) |
| `src/api/**` | Backend Architect | routers, zod schemas, envelopes, rate limits | auth, rooms, game, data, ai |
| `src/game/**` | Game Engine Developer | rules, scoring, phase machine, projection/sanitization | nothing from transport |
| `src/realtime/**` | Realtime Developer | socket handlers, presence, broadcast, timers | rooms, game, auth |
| `src/data/**` | AI Content Developer | `cards.json`, loader, validator | node |
| `src/ai/**` | AI Content Developer | provider client, draft validation | config, data |
| `tests/game`, `tests/realtime`, `tests/content` | respective owners | unit + integration | — |

**Dependency rule:** arrows point downward only.

```
api ─┐
     ├─► rooms ─► game        (game imports no transport, no IO)
realtime ─┘        ▲
                   │
data/ai ───────────┘ (content only; no game state)
```

`src/game` must stay pure: no `express`, no `socket.io`, no `fs`, no `Date.now()`
directly (use an injected `Clock`). That is what makes the rules testable and the
sanitization provable.

### Cross-module interfaces (frozen for Phase 2–4)

```ts
// src/rooms/types.ts
interface RoomStore {
  create(input: CreateRoomInput): Promise<Room>;
  get(code: string): Room | undefined;
  require(code: string): Room;                 // throws AppError NOT_FOUND
  delete(code: string): void;
  listExpired(now: number): Room[];
}

// src/game/engine.ts  (pure; returns a new state + emitted effects)
type Command =
  | { type: 'start'; playerId: string }
  | { type: 'submitGuess'; playerId: string; value: number }
  | { type: 'reveal'; playerId: string; reason: 'all_submitted' | 'deadline' | 'manual' }
  | { type: 'next'; playerId: string }
  | { type: 'restart'; playerId: string }
  | { type: 'leave'; playerId: string }
  | { type: 'disconnect'; playerId: string }
  | { type: 'reconnect'; playerId: string };

interface EngineResult {
  room: Room;                                   // new immutable snapshot
  effects: Effect[];                            // 'round:revealed' | 'game:over' | ...
  mutated: boolean;                             // false ⇒ do not bump version
}

// src/game/projection.ts
function projectState(room: Room, viewerId: string | null, now: number): GameStateView;
```

The engine never reads the wall clock: the caller passes `now` and the round
`deadlineAt` that was computed when the round started. This makes deadline tests
deterministic.

---

## 4. HTTP request lifecycle

```
request
  │
  ├─ requestId middleware      crypto.randomUUID(); res.setHeader('x-request-id')
  ├─ helmet()                  CSP off for JSON API, nosniff, frame-deny, HSTS in prod
  ├─ cors()                    strict allowlist from CORS_ORIGINS; credentials false
  ├─ express.json({limit})     32 kb; malformed JSON → VALIDATION_ERROR (400)
  ├─ rate limit                per-IP buckets per route class (see API.md)
  ├─ router
  │    ├─ zod.parse(params/query/body)   strip unknown keys; AppError VALIDATION_ERROR
  │    ├─ auth middleware (if guarded)   Bearer → verify HMAC + exp + room match
  │    ├─ service call                  RoomStore / GameEngine / deck / AI
  │    └─ serialize                     2xx JSON only; never logs body at info
  ├─ 404 handler               { error: { code: 'NOT_FOUND', … } }
  └─ error handler             AppError → mapped status; unknown → INTERNAL + requestId
```

Rules:

- Every input is zod-validated. `unknown` keys are stripped, never trusted.
- One error shape: `{ error: { code, message, details? } }`. `message` is Hebrew and
  user-facing; `details` is optional machine context.
- `AppError` carries `code`, `httpStatus`, `messageHe`, `details`. Unknown throws are
  logged at `error` with the request id and returned as `INTERNAL` with no stack.
- `misery` is never logged at `info`/`debug`, never put in an error `details`, and never
  serialized by a REST route. The only route allowed to emit it is `POST /api/ai/cards`
  (admin token), whose response type is `AiCardDraft`, not `PublicCard`.
- Responses are `Cache-Control: no-store` for room/session data.

### REST → status mapping

| Code | HTTP | When |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | bad body/query/path |
| `UNAUTHORIZED` | 401 | missing/expired/bad token, wrong room |
| `FORBIDDEN` | 403 | valid token, not host / not admin |
| `NOT_FOUND` | 404 | unknown/expired room, unknown route |
| `ROOM_FULL` | 409 | 8 seats taken |
| `ROOM_STARTED` | 409 | new seat after `lobby` |
| `NOT_ENOUGH_PLAYERS` | 409 | start with < 2 |
| `NAME_TAKEN` | 409 | same display name in room |
| `CONFLICT` | 409 | state guard failed (duplicate guess, stale action) |
| `RATE_LIMITED` | 429 | bucket exhausted |
| `AI_DISABLED` | 503 | `AI_ENABLED=false` |
| `UPSTREAM_ERROR` | 502 | AI provider failure/invalid output |
| `INTERNAL` | 500 | unexpected |

---

## 5. Socket lifecycle

One Socket.IO namespace (`/`), acknowledgements on every client→server event.

```
connect
  │  engine.io handshake (auth.token optional)
  ├─ io.use(validateOptionalToken)     socket.data.session = { playerId?, roomCode? }
  │
  ├─ room:subscribe { roomCode, token? }
  │     ├─ verify token if given (must match roomCode)
  │     ├─ load room (NOT_FOUND if missing/expired)
  │     ├─ if token valid & seated: mark connected, cancel grace timer, emit presence
  │     ├─ if no token: spectator (receives public projection only)
  │     ├─ socket.join(`room:${code}`); socket.data.roomCode = code
  │     └─ ack { ok: true, state: projectState(room, playerId, now) }
  │
  ├─ command events (game:start, guess:submit, round:next, round:reveal,
  │  game:restart, room:leave, room:state)
  │     ├─ zod-validate payload
  │     ├─ require membership (except room:state for spectators)
  │     ├─ engine command → EngineResult
  │     ├─ if mutated: version++, updatedAt, persist snapshot (fire-and-forget)
  │     ├─ broadcast per-socket state:update (one projection per recipient)
  │     ├─ emit effects (round:revealed, game:over, room:closed)
  │     └─ ack { ok: true, … }
  │
  └─ disconnect
        ├─ if seated: connected = false, start grace timer (RECONNECT_GRACE_MS)
        ├─ do NOT delete the seat; do NOT reset cards
        └─ after grace: engine 'leave' → timeout score, maybe close room
```

Hard rules:

- **One active room per socket.** A second `room:subscribe` leaves the previous
  `room:<code>` channel and unbinds the old seat first.
- **Every ack is idempotent.** Replays must not double-award:
  - `guess:submit` in `guessing` with an existing guess → `{ ok: true, submittedCount }`
    and the stored value (first write wins); no version bump.
  - `round:reveal` outside `guessing` → `{ ok: true, state }`; no second reveal.
  - `round:next` outside `reveal` → `{ ok: false, error: CONFLICT }`.
  - `game:start` outside `lobby` → `ROOM_STARTED` / `CONFLICT`.
  - `game:restart` outside `game_over` → `CONFLICT`.
- **Ack errors use the same code enum as REST**, in
  `{ ok: false, error: { code, message } }`; also emit `error:event` only for
  out-of-band failures (never both for the same command).
- **No global broadcast payload.** `state:update` is built per socket via
  `projectState(room, socketPlayerId, now)`. There is no "full state then filter".
- **Ack before/after broadcast:** mutate → bump version → ack the caller → broadcast.
  The caller's ack is authoritative; the broadcast may arrive first on the wire, which
  is safe because clients drop stale `version`s.
- **Socket payloads are not persisted.** Socket ids, presence timers and grace timers
  are ephemeral and must be cleared on `room:closed`, `room:leave` and shutdown.

### Server → client events

| Event | When | Payload |
| --- | --- | --- |
| `state:update` | any mutation or presence change | per-recipient `GameStateView` |
| `round:revealed` | entering `reveal` | `{ roundIndex, card: RevealedCard, results, awards }` |
| `game:over` | a player reaches `targetCards` | `{ winnerIds, state }` |
| `room:closed` | TTL, empty, host left | `{ reason: 'expired' \| 'empty' \| 'host_left' }` |
| `error:event` | async failure with no ack | `{ code, message }` |

---

## 6. Room and game state machine

Mirrors contract §1 exactly. `phase` is a property of the room; `round.phase` is
`guessing | reveal` and is only meaningful while the room is in those phases.

```
                 game:start (host, seated>=2)
   ┌────────┐ ─────────────────────────────────► ┌──────────┐
   │ lobby  │                                    │ guessing │
   └────────┘ ◄───────────────────────────────── └──────────┘
       ▲        game:restart (host, from game_over)     │
       │        resets cards/round/winners             │ all connected guessed
       │                                               │ OR deadline_at reached
       │                                               ▼
       │                                         ┌──────────┐
       │                                         │  reveal  │
       │                                         └──────────┘
       │                                               │ round:next (any member)
       │                                               │ winner? → game_over
       │                                               ▼
       │                                        ┌───────────┐
       └────────────────────────────────────────│ game_over │
                                                └───────────┘
```

| From | Trigger | Guard | To | Side effects |
| --- | --- | --- | --- | --- |
| `lobby` | `game:start` | host, ≥ 2 seated, phase lobby | `guessing` | `roundIndex=1`, draw card, reader = seat `(0) mod n`, `deadlineAt = now + 45 s`, arm timer |
| `guessing` | `guess:submit` | member, phase guessing, no prior guess, `now ≤ deadline` | `guessing` | store guess, `hasGuessed=true`, `submittedCount++`, version++ |
| `guessing` | all connected seated players guessed | `submittedCount ≥ connectedSeated` | `reveal` | score round, publish `misery` + results, cancel timer, version++ |
| `guessing` | timer fires at `deadlineAt` | same round still open | `reveal` | missing guesses → `timeout`/0, publish, version++ |
| `guessing` | `round:reveal` (member) | all submitted or deadline passed | `reveal` | idempotent nudge for the same transition |
| `reveal` | `round:next` | any member | `guessing` | `roundIndex++`, reader = seat `(index−1) mod n`, draw, new deadline |
| `reveal` | `round:next` and a player has `cards ≥ targetCards` | any member | `game_over` | `winnerIds = all players with cards ≥ 10`, cancel timers |
| `game_over` | `game:restart` | host | `lobby` | `cards=0`, `roundIndex=0`, `round=null`, `winnerIds=[]`, `hasGuessed=false` |
| any | `room:leave` | member | — | remove seat; host leaving closes room (`host_left`); `< 2` seated closes (`empty`) |
| any | disconnect | seated | unchanged | `connected=false`, grace timer; seat/cards preserved |
| any | grace expiry | seated, still disconnected | — | treated as `leave`; missing guess = `timeout` |
| any | TTL sweep | `now > expiresAt` | closed | `room:closed { reason: 'expired' }`, timers cleared |

### Round invariants

1. **Reader** = the player at index `(roundIndex − 1) mod playerCount` in stable join
   order. Join order is seat order and never reorders; leaving removes a seat, the
   modulo uses the current seated count.
2. **Nobody receives `misery` while `guessing`** — not the reader, not the host, not
   spectators. The reader also submits a guess.
3. **One guess per player per round, first write wins.** Enforced by an in-room map
   and by `unique (round_id, player_id)` in Postgres.
4. **`totalGuessers` is frozen at round start** (connected seated players at that
   moment). `submittedCount` is live. The early-close check compares against players
   who are connected *now*, so a mid-round disconnect cannot stall the round.
5. **Scoring** (per seated player at reveal):
   - `|guess − misery| ≤ 5` → `perfect`, 2 cards
   - `6 ≤ |guess − misery| ≤ 15` → `close`, 1 card
   - `> 15` → `miss`, 0 cards
   - no guess → `timeout`, `value=null`, `distance=null`, 0 cards
   - **reader bonus:** +1 to the reader iff **no other player** was awarded > 0
   - cards clamp at `targetCards` (10)
6. **Winners** = every player with `cards ≥ targetCards`; ties are shared victories.
7. `version` increments **only** on a real mutation. `updatedAt` and `serverTime` are
   recomputed per projection.
8. `game_over` is terminal except for host `game:restart`.

### Sanitization matrix (enforced in `projectState`)

| Field | lobby | guessing | reveal | game_over |
| --- | --- | --- | --- | --- |
| `card.id/text/category` | — | ✅ | ✅ | ✅ |
| `card.misery` / `revealedCard` | — | ❌ | ✅ | ✅ |
| own `myGuess` | — | ✅ | ✅ | ✅ |
| other guesses | — | ❌ | ✅ via `results` | ✅ |
| `results[].awarded` | — | ❌ | ✅ | ✅ |
| `players[].cards` | ✅ | ✅ | ✅ | ✅ |

`projectState(room, viewerId, now)` is the **only** function allowed to build a
`GameStateView`. REST `/api/rooms/:code` calls it with `viewerId = null`
(`myGuess` always null). Sockets call it with the bound player id. There is no
"filter later" path.

---

## 7. Timer strategy

- **One timer per open round**, stored as `{ roomCode, roundId, handle }` in a
  `TimerRegistry`. The deadline itself is absolute epoch ms on the round.
- Arm with a single `setTimeout(deadline − now)`; never `setInterval` per room.
- On fire: reload room, verify `phase === 'guessing'` **and** `round.id === roundId`,
  then run the `reveal` command. Stale timers are no-ops.
- Cancel on: reveal, `round:next`, `game:restart`, `room:leave`/close, shutdown.
- If the event loop was suspended (GC, deploy pause), the timer fires late; the
  handler still compares against `deadlineAt`, so scoring is correct. A client may
  call `round:reveal` after the deadline to force the same transition.
- A single process-level sweeper (every 60 s) reaps rooms past `expiresAt` and
  orphaned grace timers. It is the only interval in the process.
- `Clock` is injectable (`now`, `setTimeout`, `clearTimeout`) so tests advance time
  without sleeping. Timer cleanup is asserted in `tests/realtime`.

There is **no** reveal-phase timer and **no** auto-advance: `round:next` is a player
action per contract §1.6. A stalled `reveal` is bounded by `ROOM_TTL_MINUTES`.

---

## 8. Reconnection

- Grace window `RECONNECT_GRACE_MS` (60 s). Disconnect never deletes a seat.
- Client persists `{ roomCode, playerId, token, name, avatar }` under
  `omlal.session.v1` and calls `POST /api/rooms/:code/join` with `playerId` + `token`,
  or `room:subscribe` with the token.
- A valid token restores the same `playerId`, seat, cards, `hasGuessed` and (if the
  round is still open) their submitted guess. `connected` flips back to true, the
  grace timer is cancelled, and a `state:update` is broadcast.
- Join issues a **fresh token** (same payload, new `iat`/`exp`); the old one remains
  valid until its own expiry (stateless HMAC, no revocation list).
- After grace expiry the seat is removed; a returning client with the old token gets
  `UNAUTHORIZED` or `NOT_FOUND` (room closed) and must join as a new player if the
  room still accepts seats.
- Tokens are room-scoped: `room` in the payload must equal the path/socket room.
  Comparison is constant-time (`crypto.timingSafeEqual` on equal-length buffers).
- If the host disconnects, the room stays alive for the grace window; only an
  explicit `room:leave` or grace expiry closes it with `host_left`. There is no host
  migration in v1.

---

## 9. Scaling model

**v1 (shipped): exactly one Node instance.** All rooms live in that process. This is
a deliberate constraint, not an oversight: it gives linearizable room state with zero
coordination.

If horizontal scale is ever required:

1. **Sticky routing by room code.** Put a router/LB in front that hashes the 5-char
   `code` to an instance (or use Socket.IO sticky sessions). A socket and every REST
   call for that room must land on the same instance.
2. **Shared store.** Replace `InMemoryRoomStore` with a Redis-backed implementation
   behind the same `RoomStore` interface; guard each room with a short-lived lock or
   a per-room actor/queue so commands stay serialized.
3. **Shared timers.** Move the deadline set to a Redis sorted set with a single
   elected sweeper; keep the same "verify round id, then reveal" idempotency.
4. **Socket.IO Redis adapter** for cross-instance broadcast — but with room affinity
   it is only needed for observability/lobby fan-out, not gameplay.
5. **Postgres stays durability**, never the coordination layer. Do not put game
   commands in DB transactions to "solve" concurrency; that adds latency and does not
   fix multi-instance fan-out.

Capacity estimate for v1: ~1–3 k concurrent sockets per 512 MB instance at 45 s rounds
(dominated by per-socket projections, not by CPU). Measure before scaling.

---

## 10. Failure modes

| Failure | Detection | Behavior | Mitigation |
| --- | --- | --- | --- |
| Process crash / redeploy | platform health check | all live rooms lost; clients get `NOT_FOUND` on resubscribe | snapshot writes per transition; clients show "room expired"; accept for MVP |
| Event-loop stall | deadline drift | timer fires late; absolute-deadline check keeps scoring correct | keep handlers sync/short; no sync fs/crypto in hot path |
| Duplicate/stale timer | round id mismatch | no-op | cancel on every transition; registry keyed by room |
| Lost socket ack | client timeout | client retries the same command | all commands idempotent; first-write-wins guess |
| Double guess | existing map entry | return stored value + `ok` | no version bump, no double award |
| Postgres unavailable | write error | game continues; write logged with room/version | bounded retry/queue; never block ack on DB |
| Write conflict on snapshot | `version` mismatch | last-writer-wins by higher version (`where version < $new`) | version is monotonic in memory |
| AI provider down/slow | timeout / non-2xx | `UPSTREAM_ERROR` (502); deck untouched | per-request timeout, no retries beyond 1 |
| AI disabled | config | `AI_DISABLED` (503) | `AI_ENABLED=false` default |
| Hidden score leak | test + log audit | release blocker | single projection fn; `PublicCard` has no `misery`; log redaction |
| Abuse / flood | rate limiter | 429 `RATE_LIMITED` | per-IP + per-token buckets; 32 kb body cap |
| Memory growth | room count / heap | TTL sweeper removes closed rooms and timers | `ROOM_TTL_MINUTES`, clear maps on close |
| Bad origin | CORS/origin check | handshake rejected | strict `CORS_ORIGINS` allowlist |
| Clock skew (client) | `serverTime` drift | client offsets its countdown | every state carries `serverTime` |
| Graceful shutdown | SIGTERM | stop accepting, close sockets with `room:closed`, flush snapshots | `server.close()` + 10 s hard exit |

---

## 11. Deployment

### Local

```bash
cd omlal-backend
cp .env.example .env          # AUTH_SECRET >= 32 chars, ADMIN_TOKEN random
npm ci
npm run dev                   # tsx watch, http://localhost:4000
npm test                      # vitest
npm run build && npm start    # production-shaped local run
```

- Frontend origin `http://localhost:5173` must be in `CORS_ORIGINS`.
- No Supabase needed: the in-memory store is the runtime; migrations are for prod.
- Health: `curl http://localhost:4000/api/health`.

### Managed Node host (Render / Railway / Fly / ECS)

| Setting | Value |
| --- | --- |
| Build | `npm ci && npm run build` |
| Start | `npm start` (`node dist/index.js`) |
| Health check | `GET /api/health` (200) |
| Port | `$PORT` injected by platform; bind `0.0.0.0` |
| WebSockets | enabled; no request buffering; idle timeout ≥ 120 s |
| Instances | **1** (see §9); if > 1, sticky by room code |
| TLS | terminated by platform; set `NODE_ENV=production`, `trust proxy` |
| Secrets | `AUTH_SECRET`, `ADMIN_TOKEN`, `SUPABASE_SERVICE_ROLE_KEY` — never in the repo |
| Shutdown | `SIGTERM` → drain 10 s |

Migrations: run `001_schema.sql` then `002_rls.sql` via the Supabase SQL editor,
`supabase db push`, or `psql "$DATABASE_URL" -f …`. The server connects with
`service_role` (or a dedicated `omlal_app` role with equivalent grants). `anon` and
`authenticated` never receive the connection string.

Environment variables are exactly contract §8; `src/config.ts` validates them with zod
and fails fast at boot (missing/weak `AUTH_SECRET`, bad port, bad CORS list).

---

## 12. In-memory runtime store → production schema

The live `Room` object is the source of truth during a match. Postgres mirrors it for
durability, analytics and the security boundary.

| Runtime (`RoomStore`) | Postgres | Written when |
| --- | --- | --- |
| `room.code` | `rooms.code` (unique) | create |
| `room.hostId` | `rooms.host_player_id`, `room_players.is_host` | create, leave |
| `room.phase` | `rooms.phase` | every transition |
| `room.targetCards` | `rooms.target_cards` | create |
| `room.roundIndex` | `rooms.round_index` | start, next, restart |
| `room.winnerIds` | `rooms.winner_ids` | game over, restart |
| `room.version` | `rooms.version` | every mutation (monotonic) |
| `room.createdAt/updatedAt/expiresAt` | `rooms.*` | create, mutation, heartbeat |
| `player.id/name/avatar` | `players.*` | create/join |
| seat, join order | `room_players.seat` | join |
| `cards`, `connected`, `hasGuessed` | `room_players.*` | reveal, presence, guess |
| round index, reader, card, deadline | `rounds.*` | start, next |
| guess value/distance/awarded/outcome | `guesses.*` | submit (value), reveal (score) |
| deck | `cards` (loaded at boot via service_role) | content deploy / AI persist |
| AI run metadata | `ai_generation_jobs` | admin request |
| token, socket id, timers, grace timers | — (ephemeral) | never persisted |

Write policy:

- **Snapshot, not event log.** Each transition writes the room row plus the affected
  round/guesses rows. Writes are fire-and-forget with a bounded in-memory retry queue;
  a failed write never blocks an ack.
- **Optimistic concurrency.** `update rooms set … , version = $v where id = $id and
  version < $v`. A lower-version writer is ignored. In-memory `version` is the truth.
- **Idempotent upserts.** `room_players` on `(room_id, player_id)`, `rounds` on
  `(room_id, round_index)`, `guesses` on `(round_id, player_id)` — replays cannot
  double-award.
- **Never write `misery` into a client-visible path.** The server reads `cards.misery`
  with `service_role`; clients only ever get it inside a `RevealedCard` after reveal.
- On boot the server does **not** resurrect live rooms. Expired/closed rooms are
  reaped by `expires_at`; in-flight matches are intentionally ephemeral.

Mapping detail and column-level security: `docs/DATABASE_SCHEMA.md`.

---

## 13. Boundaries implementers must not cross

**REST owns:** identity bootstrap (`POST /api/rooms`, `/join`), public discovery
(`/api/cards*`, `/api/config`, `/api/health`), a public read-only snapshot
(`GET /api/rooms/:code`), the host start shortcut (`POST /api/rooms/:code/start`),
and admin AI generation (`POST /api/ai/cards`).

**Sockets own:** every in-game mutation — `guess:submit`, `round:reveal`,
`round:next`, `game:start`, `game:restart`, `room:leave` — plus all state pushes.

Consequences:

1. REST must **never** mutate guesses, reveal, advance or restart a round.
2. `POST /api/rooms/:code/start` must call the **same** `start` engine command as
   `game:start`; it is a transport alias, not a second implementation.
3. `GET /api/rooms/:code` must use `projectState(room, null, now)`; it is the only
   REST route that returns a `GameStateView`, and its `myGuess` is always null.
4. Sockets must never return another player's guess before reveal, and must never
   include `misery` in an ack or `state:update` outside `reveal`/`game_over`.
5. Both transports share the error code enum and the Hebrew messages in `docs/API.md`.
6. No route or event may read `cards.misery` from the database for a client-facing
   payload before the reveal transition.

Violations of 1–6 are contract bugs, not style issues.
