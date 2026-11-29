-- =============================================================================
-- OMLAL (אומלל) — 002_rls.sql
-- Least-privilege Row Level Security for the production schema.
--
-- Threat model
--   * The OMLAL server connects with `service_role` (BYPASSRLS) and is the only
--     writer of game state. Clients never receive a Supabase JWT in production;
--     guest tokens are signed by the OMLAL server, not Supabase Auth.
--   * These policies are a second wall. They assume a caller that carries the
--     OMLAL guest claims in the PostgREST JWT:
--         { "omlal": { "player_id": "p_...", "room_code": "ABCDE" } }
--     (set by the trusted backend if direct read-only access is ever enabled).
--   * `anon` gets exactly one grant: SELECT on public.public_cards.
--     `anon` and `authenticated` can never read public.cards, therefore they
--     can never read cards.misery before the server reveals it.
--
-- Apply after 001_schema.sql.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- Roles: present on Supabase; created locally so the migration is portable.
-- -----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end
$$;

grant usage on schema public to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Claim helpers.
-- -----------------------------------------------------------------------------
create or replace function public.omlal_claim(p_claim text)
returns text
language sql
stable
as $$
  select case
    when nullif(current_setting('request.jwt.claims', true), '') is null then null
    else (current_setting('request.jwt.claims', true)::jsonb)
         #>> string_to_array(p_claim, '.')
  end;
$$;

comment on function public.omlal_claim(text) is
  'Reads a dotted claim path (e.g. omlal.player_id) from request.jwt.claims.';

create or replace function public.current_player_id()
returns text
language sql
stable
as $$
  select public.omlal_claim('omlal.player_id');
$$;

-- SECURITY DEFINER on purpose: breaks the rooms <-> room_players policy
-- recursion. It only ever answers "is the current claimant seated here?".
create or replace function public.is_room_member(p_room_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.room_players rp
    where rp.room_id = p_room_id
      and rp.player_id = public.current_player_id()
      and rp.left_at is null
  );
$$;

comment on function public.is_room_member(uuid) is
  'True when the current JWT claimant holds a live seat in the room.';

revoke all on function public.is_room_member(uuid) from public;
grant execute on function public.is_room_member(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- Baseline privileges: strip everything, then grant the minimum.
-- -----------------------------------------------------------------------------
revoke all on table public.players            from anon, authenticated;
revoke all on table public.rooms              from anon, authenticated;
revoke all on table public.room_players       from anon, authenticated;
revoke all on table public.cards              from anon, authenticated;
revoke all on table public.rounds             from anon, authenticated;
revoke all on table public.guesses            from anon, authenticated;
revoke all on table public.ai_generation_jobs from anon, authenticated;
revoke all on table public.public_cards       from anon, authenticated;
revoke all on table public.revealed_guesses   from anon, authenticated;

-- anon: public deck projection only. No base tables, ever.
grant select on table public.public_cards to anon, authenticated;

-- authenticated: read-only on room-scoped data, plus the two narrow writes
-- below (own guess before reveal, host room updates).
grant select on table public.players       to authenticated;
grant select on table public.rooms         to authenticated;
grant select on table public.room_players  to authenticated;
grant select on table public.rounds        to authenticated;
grant select on table public.guesses       to authenticated;

grant update (name, avatar, last_seen_at) on table public.players to authenticated;
grant update on table public.rooms to authenticated;
grant insert on table public.guesses to authenticated;

-- Post-reveal projection (security_invoker => base-table RLS still applies).
grant select on table public.revealed_guesses to authenticated;

-- `cards` gets no grant at all: direct SELECT is revoked from both roles.
revoke all on table public.cards from anon, authenticated;
-- `ai_generation_jobs` is admin/service_role only.
revoke all on table public.ai_generation_jobs from anon, authenticated;

-- -----------------------------------------------------------------------------
-- RLS on every table.
-- -----------------------------------------------------------------------------
alter table public.players            enable row level security;
alter table public.rooms              enable row level security;
alter table public.room_players       enable row level security;
alter table public.cards              enable row level security;
alter table public.rounds             enable row level security;
alter table public.guesses            enable row level security;
alter table public.ai_generation_jobs enable row level security;

-- -----------------------------------------------------------------------------
-- players — a player sees and edits only their own profile.
-- -----------------------------------------------------------------------------
drop policy if exists players_select_self on public.players;
create policy players_select_self on public.players
  for select to authenticated
  using (id = public.current_player_id());

drop policy if exists players_update_self on public.players;
create policy players_update_self on public.players
  for update to authenticated
  using (id = public.current_player_id())
  with check (id = public.current_player_id());

-- No INSERT/DELETE policy: identities are created by service_role.

-- -----------------------------------------------------------------------------
-- rooms — members read their room; only the host may update it.
-- -----------------------------------------------------------------------------
drop policy if exists rooms_select_member on public.rooms;
create policy rooms_select_member on public.rooms
  for select to authenticated
  using (public.is_room_member(id));

drop policy if exists rooms_update_host on public.rooms;
create policy rooms_update_host on public.rooms
  for update to authenticated
  using (host_player_id = public.current_player_id())
  with check (host_player_id = public.current_player_id());

-- -----------------------------------------------------------------------------
-- room_players — members read the roster of rooms they sit in.
-- Seats, scores and connection flags are server-managed: no write policy.
-- -----------------------------------------------------------------------------
drop policy if exists room_players_select_member on public.room_players;
create policy room_players_select_member on public.room_players
  for select to authenticated
  using (public.is_room_member(room_id));

-- -----------------------------------------------------------------------------
-- cards — RLS enabled with zero policies: deny-all for anon/authenticated.
-- service_role bypasses; public_cards (security definer) is the only read path.
-- Do NOT add a policy here and do NOT add `misery` to public_cards.
-- -----------------------------------------------------------------------------

-- -----------------------------------------------------------------------------
-- rounds — members read rounds of their room.
-- -----------------------------------------------------------------------------
drop policy if exists rounds_select_member on public.rounds;
create policy rounds_select_member on public.rounds
  for select to authenticated
  using (public.is_room_member(room_id));

-- -----------------------------------------------------------------------------
-- guesses — own guess while the round is open; all guesses once revealed.
-- -----------------------------------------------------------------------------
drop policy if exists guesses_select_member on public.guesses;
create policy guesses_select_member on public.guesses
  for select to authenticated
  using (
    player_id = public.current_player_id()
    or exists (
      select 1
      from public.rounds r
      where r.id = guesses.round_id
        and r.revealed_at is not null
        and public.is_room_member(r.room_id)
    )
  );

drop policy if exists guesses_insert_own on public.guesses;
create policy guesses_insert_own on public.guesses
  for insert to authenticated
  with check (
    player_id = public.current_player_id()
    and exists (
      select 1
      from public.rounds r
      where r.id = guesses.round_id
        and r.revealed_at is null
        and r.phase = 'guessing'
        and now() <= r.deadline_at
        and public.is_room_member(r.room_id)
    )
  );

-- No UPDATE/DELETE policy: first write wins, enforced by
-- unique (round_id, player_id) plus this insert-only surface.

-- -----------------------------------------------------------------------------
-- ai_generation_jobs — RLS enabled with zero policies (service_role only).
-- -----------------------------------------------------------------------------

commit;
