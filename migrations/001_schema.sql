-- =============================================================================
-- OMLAL (אומלל) — 001_schema.sql
-- Production schema for Supabase / PostgreSQL 15+.
--
-- Apply order: 001_schema.sql, then 002_rls.sql.
-- The runtime game loop is authoritative in memory (see docs/ARCHITECTURE.md);
-- this schema is the durable record of players, rooms, rounds, guesses and the
-- card deck. It is also the security boundary that keeps `cards.misery`
-- unreachable from `anon` / `authenticated` (see 002_rls.sql).
--
-- Naming: snake_case, plural tables, ISO-8601 timestamptz everywhere.
-- =============================================================================

begin;

-- gen_random_uuid() — core since PG13, pgcrypto kept for older Supabase images.
create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- Shared trigger: keep updated_at honest regardless of writer.
-- -----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- players — one row per guest identity. No passwords, no email, no OAuth.
-- -----------------------------------------------------------------------------
create table if not exists public.players (
  id            text        primary key
                            check (id ~ '^p_[A-Za-z0-9]{3,61}$'),
  name          text        not null
                            check (char_length(btrim(name)) between 2 and 20),
  avatar        text        not null
                            check (avatar ~ '^[a-z][a-z0-9_-]{0,23}$'),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now()
);

comment on table public.players is
  'Guest identities. Created and mutated by the OMLAL server only.';

-- -----------------------------------------------------------------------------
-- ai_generation_jobs — audit trail for the admin-only AI card pipeline.
-- -----------------------------------------------------------------------------
create table if not exists public.ai_generation_jobs (
  id               uuid        primary key default gen_random_uuid(),
  provider         text        not null
                               check (char_length(btrim(provider)) between 1 and 40),
  model            text        check (model is null or char_length(model) <= 120),
  category         text        not null
                               check (char_length(btrim(category)) between 1 and 40),
  theme            text        check (theme is null or char_length(theme) <= 200),
  requested_count  smallint    not null check (requested_count between 1 and 50),
  produced_count   smallint    not null default 0
                               check (produced_count between 0 and 50),
  persist          boolean     not null default false,
  status           text        not null default 'queued'
                               check (status in ('queued', 'running', 'succeeded', 'failed')),
  error            text,
  requested_by     text        check (requested_by is null or char_length(requested_by) <= 120),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  finished_at      timestamptz,
  check (produced_count <= requested_count)
);

comment on table public.ai_generation_jobs is
  'Admin-only AI draft runs. Never exposed to anon/authenticated.';

-- -----------------------------------------------------------------------------
-- cards — the deck. `misery` is the hidden score and must never be readable
-- by anon/authenticated. Public reads go through the public_cards view.
-- -----------------------------------------------------------------------------
create table if not exists public.cards (
  id          text        primary key
                          check (id ~ '^[A-Za-z0-9_-]{3,64}$'),
  text        text        not null
                          check (char_length(btrim(text)) between 3 and 280),
  category    text        not null
                          check (char_length(btrim(category)) between 1 and 40),
  misery      smallint    not null check (misery between 1 and 100),
  source      text        not null default 'seed'
                          check (source in ('seed', 'ai', 'manual')),
  active      boolean     not null default true,
  ai_job_id   uuid        references public.ai_generation_jobs (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table public.cards is
  'Deck. Direct SELECT is revoked from anon/authenticated; use public_cards.';
comment on column public.cards.misery is
  'HIDDEN SCORE 1..100. Never grant column access to anon/authenticated.';

-- -----------------------------------------------------------------------------
-- rooms — one row per match. `code` is the join code (5 chars, no 0/O/1/I).
-- -----------------------------------------------------------------------------
create table if not exists public.rooms (
  id              uuid        primary key default gen_random_uuid(),
  code            text        not null unique
                              check (code ~ '^[A-HJ-NP-Z2-9]{5}$'),
  host_player_id  text        not null
                              references public.players (id) on delete restrict,
  phase           text        not null default 'lobby'
                              check (phase in ('lobby', 'guessing', 'reveal', 'game_over')),
  target_cards    smallint    not null default 10
                              check (target_cards between 1 and 10),
  round_index     integer     not null default 0 check (round_index >= 0),
  winner_ids      text[]      not null default '{}',
  version         bigint      not null default 0 check (version >= 0),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  expires_at      timestamptz not null default (now() + interval '180 minutes'),
  closed_at       timestamptz,
  closed_reason   text        check (closed_reason in ('expired', 'empty', 'host_left')),
  check (closed_at is null or closed_reason is not null)
);

comment on table public.rooms is
  'Match metadata. Runtime timers and sockets live in memory, not here.';

-- -----------------------------------------------------------------------------
-- room_players — seat assignment, join order and per-room score.
-- -----------------------------------------------------------------------------
create table if not exists public.room_players (
  room_id      uuid        not null references public.rooms (id) on delete cascade,
  player_id    text        not null references public.players (id) on delete cascade,
  seat         smallint    not null check (seat between 0 and 7),
  is_host      boolean     not null default false,
  cards        smallint    not null default 0 check (cards between 0 and 10),
  connected    boolean     not null default true,
  has_guessed  boolean     not null default false,
  joined_at    timestamptz not null default now(),
  left_at      timestamptz,
  primary key (room_id, player_id),
  unique (room_id, seat)
);

comment on table public.room_players is
  'Seats in join order. seat 0..7 defines reader rotation.';

-- -----------------------------------------------------------------------------
-- rounds — one row per guessing round. `index` is 1-based.
-- -----------------------------------------------------------------------------
create table if not exists public.rounds (
  id               uuid        primary key default gen_random_uuid(),
  room_id          uuid        not null references public.rooms (id) on delete cascade,
  round_index      integer     not null check (round_index >= 1),
  reader_id        text        not null references public.players (id) on delete restrict,
  card_id          text        references public.cards (id) on delete restrict,
  phase            text        not null default 'guessing'
                               check (phase in ('guessing', 'reveal')),
  total_guessers   smallint    not null check (total_guessers between 1 and 8),
  submitted_count  smallint    not null default 0
                               check (submitted_count between 0 and 8),
  started_at       timestamptz not null default now(),
  deadline_at      timestamptz not null,
  revealed_at      timestamptz,
  unique (room_id, round_index),
  check (deadline_at > started_at),
  check (submitted_count <= total_guessers),
  check (revealed_at is null or revealed_at >= started_at)
);

comment on table public.rounds is
  'Round lifecycle record. revealed_at is the single source of truth for whether guesses may be published.';

-- -----------------------------------------------------------------------------
-- guesses — exactly one per player per round. First write wins.
-- -----------------------------------------------------------------------------
create table if not exists public.guesses (
  id            uuid        primary key default gen_random_uuid(),
  round_id      uuid        not null references public.rounds (id) on delete cascade,
  player_id     text        not null references public.players (id) on delete cascade,
  value         smallint    check (value between 1 and 100),
  distance      smallint    check (distance between 0 and 99),
  awarded       smallint    not null default 0 check (awarded in (0, 1, 2)),
  outcome       text        not null default 'miss'
                            check (outcome in ('perfect', 'close', 'miss', 'timeout')),
  submitted_at  timestamptz not null default now(),
  unique (round_id, player_id),
  check (
    (outcome = 'timeout' and value is null and distance is null and awarded = 0)
    or (outcome <> 'timeout' and value is not null)
  )
);

comment on table public.guesses is
  'One guess per player per round. Rows for unrevealed rounds are hidden by RLS.';

-- -----------------------------------------------------------------------------
-- updated_at triggers
-- -----------------------------------------------------------------------------
drop trigger if exists trg_players_updated_at on public.players;
create trigger trg_players_updated_at
  before update on public.players
  for each row execute function public.set_updated_at();

drop trigger if exists trg_rooms_updated_at on public.rooms;
create trigger trg_rooms_updated_at
  before update on public.rooms
  for each row execute function public.set_updated_at();

drop trigger if exists trg_cards_updated_at on public.cards;
create trigger trg_cards_updated_at
  before update on public.cards
  for each row execute function public.set_updated_at();

drop trigger if exists trg_ai_generation_jobs_updated_at on public.ai_generation_jobs;
create trigger trg_ai_generation_jobs_updated_at
  before update on public.ai_generation_jobs
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- Indexes
-- -----------------------------------------------------------------------------
create index if not exists idx_rooms_open_expiry
  on public.rooms (expires_at)
  where closed_at is null;

create index if not exists idx_rooms_host
  on public.rooms (host_player_id);

create index if not exists idx_room_players_player
  on public.room_players (player_id);

create index if not exists idx_room_players_active_seat
  on public.room_players (room_id, seat)
  where left_at is null;

create index if not exists idx_cards_category_active
  on public.cards (category)
  where active;

create index if not exists idx_cards_ai_job
  on public.cards (ai_job_id)
  where ai_job_id is not null;

create index if not exists idx_rounds_room_index
  on public.rounds (room_id, round_index desc);

create index if not exists idx_rounds_card
  on public.rounds (card_id);

create index if not exists idx_rounds_pending_deadline
  on public.rounds (deadline_at)
  where revealed_at is null;

create index if not exists idx_guesses_round
  on public.guesses (round_id);

create index if not exists idx_guesses_player
  on public.guesses (player_id);

create index if not exists idx_ai_jobs_status
  on public.ai_generation_jobs (status, created_at desc);

-- -----------------------------------------------------------------------------
-- public_cards — the ONLY public projection of the deck.
--
-- security_invoker = false (deliberate): the view runs as its owner so that
-- anon/authenticated can read card text/category without any grant on
-- public.cards, and therefore without any path to `misery`.
-- -----------------------------------------------------------------------------
create or replace view public.public_cards
with (security_invoker = false)
as
select
  c.id,
  c.text,
  c.category
from public.cards c
where c.active = true;

comment on view public.public_cards is
  'Public deck projection. Deliberately excludes misery. Do not add misery here.';

-- -----------------------------------------------------------------------------
-- revealed_guesses — guesses are publishable only after the round is revealed.
-- security_invoker = true so the caller's RLS policies on guesses/rounds/rooms
-- still apply (membership + revealed_at).
-- -----------------------------------------------------------------------------
create or replace view public.revealed_guesses
with (security_invoker = true)
as
select
  r.room_id,
  rm.code as room_code,
  r.round_index,
  g.player_id,
  g.value,
  g.distance,
  g.awarded,
  g.outcome,
  r.revealed_at
from public.guesses g
join public.rounds r on r.id = g.round_id
join public.rooms rm on rm.id = r.room_id
where r.revealed_at is not null;

comment on view public.revealed_guesses is
  'Post-reveal guess projection. Rows exist only for rounds with revealed_at set.';

commit;
