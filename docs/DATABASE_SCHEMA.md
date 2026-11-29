# OMLAL — Database Schema

**Target:** Supabase / PostgreSQL 15+ · **Migrations:** `migrations/001_schema.sql`,
`migrations/002_rls.sql` · **Runtime mapping:** `docs/ARCHITECTURE.md` §12

The live match runs in memory. This schema is the durable record and the **security
boundary** that keeps the hidden `misery` score out of every client-reachable path.

---

## 1. Entity map

```
players 1 ────< room_players >──── 1 rooms
   │                                  │
   │                                  │
   │ 1                                │ 1
   └──────────< rounds >──────────────┘
                  │ 1
                  │
                  └────< guesses >──── players
cards 1 ──────────< rounds
ai_generation_jobs 1 ──< cards (ai_job_id, nullable)
```

- `players` — guest identities, no credentials.
- `rooms` — one match, unique 5-char join code, host, phase, version.
- `room_players` — seats (join order = `seat`), per-room score and presence.
- `cards` — deck, including the hidden `misery` column.
- `rounds` — one row per 1-based round; `revealed_at` gates guess publication.
- `guesses` — one row per player per round; first write wins.
- `ai_generation_jobs` — admin-only audit of AI draft runs.

All tables use `timestamptz`, snake_case, and explicit `check` constraints that mirror
the game rules. `updated_at` is maintained by `public.set_updated_at()` triggers on
`players`, `rooms`, `cards`, `ai_generation_jobs`.

---

## 2. Tables

### 2.1 `players`

| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `text` | PK, `^p_[A-Za-z0-9]{3,61}$` | guest id, e.g. `p_7f3a91` |
| `name` | `text` | not null, 2–20 chars after trim | display name |
| `avatar` | `text` | not null, `^[a-z][a-z0-9_-]{0,23}$` | preset id, e.g. `panda` |
| `created_at` | `timestamptz` | not null, default `now()` | |
| `updated_at` | `timestamptz` | not null, default `now()`, trigger | |
| `last_seen_at` | `timestamptz` | not null, default `now()` | presence hint for cleanup |

Indexes: PK only (lookups are by id). Deletion is `restrict` from `rooms.host_player_id`
and `rounds.reader_id`, so history stays intact.

### 2.2 `rooms`

| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` | internal id |
| `code` | `text` | not null, unique, `^[A-HJ-NP-Z2-9]{5}$` | join code; excludes `0 O 1 I` |
| `host_player_id` | `text` | not null, FK → `players.id` `on delete restrict` | host |
| `phase` | `text` | not null, `lobby \| guessing \| reveal \| game_over` | mirrors contract |
| `target_cards` | `smallint` | not null default 10, 1–10 | contract: 10 |
| `round_index` | `integer` | not null default 0, ≥ 0 | 0 in lobby |
| `winner_ids` | `text[]` | not null default `'{}'` | validated by app against seated players |
| `version` | `bigint` | not null default 0, ≥ 0 | monotonic per room |
| `created_at` | `timestamptz` | not null, default `now()` | |
| `updated_at` | `timestamptz` | not null, default `now()`, trigger | |
| `expires_at` | `timestamptz` | not null, default `now() + 180 min` | `ROOM_TTL_MINUTES` |
| `closed_at` | `timestamptz` | nullable | |
| `closed_reason` | `text` | `expired \| empty \| host_left`, nullable | required iff `closed_at` set |

Indexes:

- `unique (code)` — join lookup.
- `idx_rooms_open_expiry (expires_at) where closed_at is null` — TTL sweeper.
- `idx_rooms_host (host_player_id)` — host queries/cleanup.

### 2.3 `room_players`

| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `room_id` | `uuid` | PK part, FK → `rooms.id` `on delete cascade` | |
| `player_id` | `text` | PK part, FK → `players.id` `on delete cascade` | |
| `seat` | `smallint` | not null, 0–7, `unique (room_id, seat)` | join order / reader rotation |
| `is_host` | `boolean` | not null default false | denormalized host flag |
| `cards` | `smallint` | not null default 0, 0–10 | score, clamped at target |
| `connected` | `boolean` | not null default true | presence, not durable truth |
| `has_guessed` | `boolean` | not null default false | current round |
| `joined_at` | `timestamptz` | not null default `now()` | |
| `left_at` | `timestamptz` | nullable | soft leave; excluded from roster |

Primary key `(room_id, player_id)`; unique `(room_id, seat)`.
Indexes: `idx_room_players_player (player_id)`, `idx_room_players_active_seat
(room_id, seat) where left_at is null`.

### 2.4 `cards`

| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `text` | PK, `^[A-Za-z0-9_-]{3,64}$` | `c001`, `ai_…` |
| `text` | `text` | not null, 3–280 chars after trim | Hebrew scenario |
| `category` | `text` | not null, 1–40 chars after trim | Hebrew label |
| `misery` | `smallint` | not null, **1–100** | **HIDDEN** |
| `source` | `text` | not null default `seed`, `seed \| ai \| manual` | provenance |
| `active` | `boolean` | not null default true | deck inclusion |
| `ai_job_id` | `uuid` | FK → `ai_generation_jobs.id` `on delete set null` | |
| `created_at` | `timestamptz` | not null default `now()` | |
| `updated_at` | `timestamptz` | not null default `now()`, trigger | |

Indexes: `idx_cards_category_active (category) where active`,
`idx_cards_ai_job (ai_job_id) where ai_job_id is not null`.

### 2.5 `rounds`

| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` | |
| `room_id` | `uuid` | not null, FK → `rooms.id` `on delete cascade` | |
| `round_index` | `integer` | not null, ≥ 1, `unique (room_id, round_index)` | 1-based |
| `reader_id` | `text` | not null, FK → `players.id` `on delete restrict` | |
| `card_id` | `text` | FK → `cards.id` `on delete restrict`, nullable | null before draw |
| `phase` | `text` | not null default `guessing`, `guessing \| reveal` | |
| `total_guessers` | `smallint` | not null, 1–8 | frozen at round start |
| `submitted_count` | `smallint` | not null default 0, 0–8, `≤ total_guessers` | live |
| `started_at` | `timestamptz` | not null default `now()` | |
| `deadline_at` | `timestamptz` | not null, `> started_at` | `started_at + 45 s` |
| `revealed_at` | `timestamptz` | nullable, `≥ started_at` | **publication gate** |

Indexes: `idx_rounds_room_index (room_id, round_index desc)`,
`idx_rounds_card (card_id)`, `idx_rounds_pending_deadline (deadline_at)
where revealed_at is null`.

### 2.6 `guesses`

| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` | |
| `round_id` | `uuid` | not null, FK → `rounds.id` `on delete cascade` | |
| `player_id` | `text` | not null, FK → `players.id` `on delete cascade` | |
| `value` | `smallint` | nullable, **1–100** | null only for `timeout` |
| `distance` | `smallint` | nullable, 0–99 | `\|value − misery\|` |
| `awarded` | `smallint` | not null default 0, `0 \| 1 \| 2` | cards granted |
| `outcome` | `text` | not null default `miss`, `perfect \| close \| miss \| timeout` | |
| `submitted_at` | `timestamptz` | not null default `now()` | |

Primary key `id`; `unique (round_id, player_id)` enforces **first write wins**.
Composite check enforces the timeout shape:
`outcome='timeout' ⇒ value is null and distance is null and awarded=0`, and
`outcome<>'timeout' ⇒ value is not null`.
Indexes: `idx_guesses_round (round_id)`, `idx_guesses_player (player_id)`.

### 2.7 `ai_generation_jobs`

| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` | |
| `provider` | `text` | not null, 1–40 chars | `local`, `openai`, … |
| `model` | `text` | nullable, ≤ 120 | |
| `category` | `text` | not null, 1–40 | requested category |
| `theme` | `text` | nullable, ≤ 200 | |
| `requested_count` | `smallint` | not null, 1–50 | |
| `produced_count` | `smallint` | not null default 0, 0–50, `≤ requested_count` | |
| `persist` | `boolean` | not null default false | requested persistence |
| `status` | `text` | not null default `queued`, `queued \| running \| succeeded \| failed` | |
| `error` | `text` | nullable | redacted message |
| `requested_by` | `text` | nullable, ≤ 120 | admin label/hash, never the raw token |
| `created_at` | `timestamptz` | not null default `now()` | |
| `updated_at` | `timestamptz` | not null default `now()`, trigger | |
| `finished_at` | `timestamptz` | nullable | |

Index: `idx_ai_jobs_status (status, created_at desc)`.

---

## 3. Hidden-score protection

This is the core security design. It has three independent layers.

### Layer 1 — no base-table access

`public.cards` has **no grant** for `anon` or `authenticated`:

```sql
revoke all on table public.cards from anon, authenticated;
```

RLS is enabled on `cards` with **zero policies**. Even if a grant were accidentally
added, the table would still deny every row to those roles. `service_role`
(BYPASSRLS) is the only reader/writer, and it lives only on the server.

### Layer 2 — a narrow public view

```sql
create view public.public_cards with (security_invoker = false) as
select id, text, category
from public.cards
where active = true;
```

- Runs as its owner, so `anon` can read it **without** any grant on `cards`.
- Projects exactly `id`, `text`, `category`. There is no `misery` column in the view
  definition, so no `select *` can surface it.
- `anon` and `authenticated` receive `select` on this view only.

The backend's `GET /api/cards` and `GET /api/cards/categories` use this view (or the
in-memory deck) and serialize `PublicCard`, which has no `misery` property.

### Layer 3 — reveal-gated guesses

`rounds.revealed_at` is the publication gate. `revealed_guesses` is
`security_invoker = true`, so the caller's RLS still applies, and it filters
`where r.revealed_at is not null`:

```sql
select r.room_id, rm.code, r.round_index, g.player_id,
       g.value, g.distance, g.awarded, g.outcome, r.revealed_at
from public.guesses g
join public.rounds r on r.id = g.round_id
join public.rooms  rm on rm.id = r.room_id
where r.revealed_at is not null;
```

A player may always read **their own** guess (even mid-round); every other guess
becomes readable only after `revealed_at` is set. `misery` is never in this view — it
is only ever delivered by the server as part of a `RevealedCard` after reveal.

### What is deliberately absent

- No `misery` column in `public_cards`, `revealed_guesses`, or any OpenAPI public
  schema.
- No RLS policy on `cards` for `anon`/`authenticated`.
- No `select *` endpoint over `cards`; the API maps explicit fields.
- No `misery` in logs at `info`/`debug`, error `details`, or socket acks before reveal.

**Do not** "fix" a permission error by granting `select` on `cards` or by adding
`misery` to `public_cards`. Use `service_role` on the server.

---

## 4. RLS strategy

RLS is enabled on **every** table (`players`, `rooms`, `room_players`, `cards`,
`rounds`, `guesses`, `ai_generation_jobs`). Default is deny.

Guest claims (only if direct read-only access is ever enabled) are read from the
PostgREST JWT:

```json
{ "omlal": { "player_id": "p_7f3a91", "room_code": "K7M2Q" } }
```

Helpers:

- `public.omlal_claim(text)` — dotted claim lookup.
- `public.current_player_id()` — `omlal.player_id`.
- `public.is_room_member(uuid)` — `security definer`, breaks
  `rooms ↔ room_players` policy recursion; true only for a live seat
  (`left_at is null`).

| Table | `anon` | `authenticated` | Policy summary |
| --- | --- | --- | --- |
| `players` | none | `select`, `update(name, avatar, last_seen_at)` | own row only |
| `rooms` | none | `select`, `update` | member read; host-only update |
| `room_players` | none | `select` | member roster read; no writes (server-managed) |
| `cards` | none | none | RLS on, zero policies; `service_role` only |
| `rounds` | none | `select` | member read |
| `guesses` | none | `select`, `insert` | own guess while open; all after reveal; insert-only |
| `ai_generation_jobs` | none | none | RLS on, zero policies; admin/server only |
| `public_cards` (view) | `select` | `select` | no `misery` |
| `revealed_guesses` (view) | none | `select` | `revealed_at is not null` + membership |

Policies in `002_rls.sql`:

- `players_select_self`, `players_update_self`
- `rooms_select_member`, `rooms_update_host`
- `room_players_select_member`
- `rounds_select_member`
- `guesses_select_member`, `guesses_insert_own`

Write restrictions:

- **Players write only their own guess, before reveal.** `guesses_insert_own`
  requires `player_id = current_player_id()`, a `guessing` round with
  `revealed_at is null`, `now() <= deadline_at`, and a live seat. There is no
  `update`/`delete` grant, so the first insert wins.
- **Host-only room updates.** `rooms_update_host` requires
  `host_player_id = current_player_id()` in both `using` and `with check`.
- **No client writes** to `players` inserts, `room_players`, `rounds`,
  `cards`, or `ai_generation_jobs`.

Production reality: the browser never holds a Supabase JWT, so these policies are a
defense-in-depth wall. The server uses `service_role` and bypasses RLS by design.

---

## 5. Grants summary (`002_rls.sql`)

```sql
-- anon: one grant only
grant select on public.public_cards to anon, authenticated;

-- authenticated: room-scoped reads
grant select on public.players, public.rooms, public.room_players,
                public.rounds, public.guesses to authenticated;
grant select on public.revealed_guesses to authenticated;

-- narrow writes
grant update (name, avatar, last_seen_at) on public.players to authenticated;
grant update on public.rooms to authenticated;          -- host policy gates it
grant insert on public.guesses to authenticated;        -- own, open round only

-- hidden score: never
revoke all on public.cards from anon, authenticated;
revoke all on public.ai_generation_jobs from anon, authenticated;
```

`public_cards` is `security_invoker = false` (definer) on purpose.
`revealed_guesses` is `security_invoker = true` so base-table RLS applies.

---

## 6. Migrations, retention, operations

### Apply

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/001_schema.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/002_rls.sql
```

Supabase: paste both files into the SQL editor in order, or `supabase db push` with
them under `supabase/migrations/`. `001` is wrapped in a transaction; `002` too.

### Verify

```sql
-- every table must have RLS on
select relname, relrowsecurity
from pg_class
where relnamespace = 'public'::regnamespace and relkind = 'r'
order by relname;

-- cards must have no anon/authenticated grant
select grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'public' and table_name = 'cards';

-- the public view must not contain misery
select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'public_cards';
```

### Retention

- Closed rooms: keep 30 days for debugging, then delete (cascades rounds/guesses).
- `ai_generation_jobs`: keep 90 days; `cards.ai_job_id` becomes null on delete.
- `players`: delete when no `room_players` row and `last_seen_at` older than 90 days.
- Never soft-delete `guesses`; they are the audit of awards.

### Concurrency

- `rooms.version` is the optimistic lock. The server writes with
  `where version < $new_version`; lower-version writers are ignored.
- Unique keys (`rooms.code`, `room_players (room_id, seat)`,
  `rounds (room_id, round_index)`, `guesses (round_id, player_id)`) make replays
  idempotent and prevent double seats/rounds/guesses.

### Backups

Supabase PITR or daily logical dumps. The deck (`cards`) is the only content that is
expensive to lose; export it after every content deploy.
