# OMLAL (אומלל) — Backend

Realtime multiplayer party game backend. Guest-only, Hebrew-first, 2–8 players,
45-second rounds, hidden misery scores revealed only at the end of each round.

Node 20 · TypeScript · Express 4 · Socket.IO 4 · zod · Vitest · Supabase/Postgres.

> **Repository status:** Phase 1 ships the architecture, database schema, migrations,
> OpenAPI contract and API reference. The server source (`src/**`) lands in Phase 2
> under the ownership rules in `../PROJECT_PLAN.md`. The scripts below are the
> intended interface and become runnable as `src/` is implemented.

---

## Stack

| Layer | Choice | Why |
| --- | --- | --- |
| Runtime | Node.js ≥ 20, CommonJS output | stable, long-supported, simple deploy |
| HTTP | Express 4 | small surface, well-understood middleware |
| Realtime | Socket.IO 4 | acks, rooms, reconnection built in |
| Validation | zod | one schema per input, typed output |
| Auth | HMAC-SHA256 guest tokens | no passwords/OAuth; room-scoped, 24 h TTL |
| Tests | Vitest + supertest + socket.io-client | fast unit + real transport tests |
| Durability | Supabase / PostgreSQL 15+ | RLS + column-level hidden-score protection |
| Content | `cards.json` + optional AI pipeline | 250+ validated Hebrew cards |

---

## Quick start

```bash
cp .env.example .env      # set AUTH_SECRET (32+ chars) and ADMIN_TOKEN
npm ci
npm run dev               # http://localhost:4000
curl http://localhost:4000/api/health
```

Frontend (separate repo) runs on `http://localhost:5173`; keep it in `CORS_ORIGINS`.
No database is required locally: the game runs on the in-memory room store.

---

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | `tsx watch src/index.ts` — hot reload |
| `npm run build` | `tsc -p tsconfig.json` → `dist/` |
| `npm start` | `node dist/index.js` |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | full Vitest suite |
| `npm run test:watch` | Vitest watch mode |
| `npm run test:game` | `tests/game` (pure rules/scoring) |
| `npm run test:realtime` | `tests/realtime` (sockets, timers, reconnect) |
| `npm run validate:cards` | validates `src/data/cards.json` (250+ cards, unique text, misery 1–100) |
| `npm run contract:validate` | `openapi-typescript docs/openapi.yaml -o .tmp/openapi.d.ts` |

Manual contract check (no install needed):

```bash
npx --yes openapi-typescript@7 docs/openapi.yaml -o .tmp/openapi.d.ts
```

---

## Environment variables

Copy `.env.example` → `.env`. `src/config.ts` validates everything with zod and exits
on the first invalid value.

| Variable | Default | Required | Notes |
| --- | --- | --- | --- |
| `NODE_ENV` | `development` | no | `development \| test \| production` |
| `PORT` | `4000` | no | platform may inject `$PORT` |
| `CORS_ORIGINS` | `http://localhost:5173` | no | comma-separated allowlist |
| `AUTH_SECRET` | — | **yes** | ≥ 32 chars; HMAC key for guest tokens |
| `TOKEN_TTL_HOURS` | `24` | no | token lifetime |
| `ROUND_SECONDS` | `45` | no | round length |
| `RECONNECT_GRACE_MS` | `60000` | no | seat grace after disconnect |
| `ROOM_TTL_MINUTES` | `180` | no | idle room reaping |
| `ADMIN_TOKEN` | — | **yes in prod** | `x-admin-token` for AI endpoints |
| `AI_ENABLED` | `false` | no | gate for `/api/ai/cards` |
| `AI_BASE_URL` | empty | if AI on | provider endpoint |
| `AI_API_KEY` | empty | if AI on | provider key |
| `AI_MODEL` | empty | if AI on | provider model |
| `AI_ALLOW_PERSIST` | `false` | no | allow `persist: true` writes |
| `LOG_LEVEL` | `info` | no | `error \| warn \| info \| debug` |
| `SUPABASE_URL` | empty | prod | project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | empty | prod | server-only; never ship to browsers |

Never commit `.env`. `.gitignore` already excludes it.

---

## Local run

```bash
npm ci
npm run dev
```

- Binds `0.0.0.0:4000`.
- `GET /api/health` → `{ "status": "ok", … }`.
- `GET /api/config` → frozen rule constants.
- `GET /api/cards` → public deck, never `misery`.
- Socket.IO shares the same port; connect to `http://localhost:4000`.

Two-browser smoke test (after Phase 2/3): create a room in one tab, join by code in the
second, start as host, submit guesses, confirm the reveal publishes `misery` and
awards exactly once.

---

## Tests

```bash
npm test                 # everything
npm run test:game        # rules, scoring, sanitization, reader bonus
npm run test:realtime    # socket lifecycle, timers, reconnect, idempotency
npm run typecheck
npm run build
```

Required before reporting any backend change:

1. `npm run build` exits 0.
2. `npm test` exits 0.
3. `npx --yes openapi-typescript@7 docs/openapi.yaml -o .tmp/openapi.d.ts` exits 0.
4. Hidden-score test: no `misery` in any pre-reveal REST body, ack, or `state:update`.

---

## Migrations and deployment

### Apply the schema (Supabase / Postgres 15+)

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/001_schema.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/002_rls.sql
```

Or paste both files into the Supabase SQL editor **in order**. `001` creates tables,
checks, indexes, the `updated_at` trigger and the `public_cards` / `revealed_guesses`
views. `002` enables RLS on every table, installs least-privilege policies, and revokes
all access to `cards` (so `misery` is unreachable) from `anon` and `authenticated`.

Verify:

```sql
select relname, relrowsecurity from pg_class
where relnamespace = 'public'::regnamespace and relkind = 'r';
```

Every table must show `relrowsecurity = true`.

### Managed Node host (Render / Railway / Fly / ECS)

| Setting | Value |
| --- | --- |
| Build | `npm ci && npm run build` |
| Start | `npm start` |
| Health check | `GET /api/health` |
| Instances | **1** (in-memory authority; see `docs/ARCHITECTURE.md` §9) |
| WebSockets | enabled, idle timeout ≥ 120 s |
| Port | `$PORT`, bind `0.0.0.0` |
| Secrets | `AUTH_SECRET`, `ADMIN_TOKEN`, `SUPABASE_SERVICE_ROLE_KEY` |
| Shutdown | `SIGTERM` → drain up to 10 s |

If you ever run more than one instance, add sticky routing by room code first. The
game loop is single-writer by design.

---

## Repository layout

```
omlal-backend/
├─ docs/
│  ├─ ARCHITECTURE.md      # topology, lifecycle, state machine, scaling, deployment
│  ├─ DATABASE_SCHEMA.md   # tables, constraints, indexes, RLS, hidden-score design
│  ├─ API.md               # human-readable REST reference + Hebrew error messages
│  └─ openapi.yaml         # OpenAPI 3.1 source of truth for the frontend client
├─ migrations/
│  ├─ 001_schema.sql       # tables, checks, FKs, indexes, views, trigger
│  └─ 002_rls.sql          # RLS on every table, least-privilege policies, revokes
├─ src/                    # Phase 2+
│  ├─ config.ts            # zod env validation
│  ├─ app.ts               # Express app factory (middleware, routers, errors)
│  ├─ index.ts             # http.Server + Socket.IO + graceful shutdown
│  ├─ auth/                # HMAC guest tokens, bearer/socket middleware
│  ├─ rooms/               # RoomStore interface + in-memory implementation
│  ├─ api/                 # REST routers, zod schemas, error envelope
│  ├─ game/                # pure rules, scoring, phase machine, projection
│  ├─ realtime/            # socket handlers, presence, broadcast, timers
│  ├─ data/                # cards.json + loader/validator
│  └─ ai/                  # AI provider client + draft validation
├─ tests/
│  ├─ game/                # rules, scoring, sanitization
│  ├─ realtime/            # sockets, timers, reconnect
│  └─ content/             # deck validation
├─ scripts/validate-cards.ts
├─ .env.example
├─ package.json
├─ tsconfig.json
└─ vitest.config.ts
```

---

## Security invariants

1. `misery` never appears in a public REST response, a pre-reveal socket ack, or an
   `info`-level log.
2. `cards` has no grant for `anon`/`authenticated`; `public_cards` is the only public
   projection and has no `misery` column.
3. RLS is enabled on every table; default deny.
4. Guest tokens are HMAC-signed, constant-time compared, room-scoped and expiring.
5. Every input is zod-validated; unknown fields are stripped.
6. No client ever receives a Supabase key. The browser only sees this API.

## Related documents

- `../INTEGRATION_CONTRACT.md` — authoritative cross-repo contract
- `../PROJECT_PLAN.md` — phases, ownership, gates
- `docs/ARCHITECTURE.md` — runtime and module design
- `docs/DATABASE_SCHEMA.md` — schema and RLS detail
- `docs/API.md` — endpoint reference
