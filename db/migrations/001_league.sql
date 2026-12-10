-- JIMULATOR 2v2 Sim Golf League — league structure (plain Postgres, for Neon)
-- Settings, commissioner logins, the 8 golfers, 4 permanent teams, the 5 fixed events,
-- each team's own tee time per event, and entry fees.

create schema if not exists app_private;
revoke all on schema app_private from public;

-- ---------------------------------------------------------------------------
-- Settings (single row)
-- ---------------------------------------------------------------------------
create table public.league_settings (
  id smallint primary key default 1 check (id = 1),
  league_name text not null default 'JIMULATOR 2v2 Sim Golf League',
  season_year int not null,
  entry_fee numeric(6, 2) not null default 20 check (entry_fee >= 0),
  payout_note text not null default 'The league prize pot and payout structure are to be determined and will be announced before the league ends.',
  time_zone text not null default 'America/Chicago' check (time_zone = 'America/Chicago'),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Commissioner logins. Passwords are stored only as bcrypt hashes (pgcrypto).
-- The website's server checks the password and keeps a session per device.
-- ---------------------------------------------------------------------------
create extension if not exists pgcrypto;

create table public.commissioners (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(trim(email))),
  password_hash text not null,
  created_at timestamptz not null default now()
);

create table app_private.sessions (
  token_hash text primary key,
  commissioner_id uuid not null references public.commissioners (id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table app_private.login_attempts (
  email text not null,
  ok boolean not null,
  at timestamptz not null default now()
);

-- Set inside the workflow functions so their writes pass the guard triggers.
create or replace function app_private.in_workflow()
returns boolean language sql stable as $$
  select coalesce(current_setting('jimulator.workflow', true), '') = 'on';
$$;


-- ---------------------------------------------------------------------------
-- Golfers (8)
-- ---------------------------------------------------------------------------
create table public.players (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  -- Used only to build balanced teams. Never used for scoring.
  handicap_index numeric(3, 1) check (handicap_index between -10 and 54),
  created_at timestamptz not null default now()
);

create or replace function app_private.players_max_eight()
returns trigger language plpgsql as $$
begin
  if (select count(*) from public.players) >= 8 then
    raise exception 'The league has 8 golfers.' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger players_max_eight before insert on public.players
  for each row execute function app_private.players_max_eight();

-- ---------------------------------------------------------------------------
-- Teams: 4 permanent two-person teams
-- ---------------------------------------------------------------------------
create table public.teams (
  id uuid primary key default gen_random_uuid(),
  team_number smallint not null unique check (team_number between 1 and 4),
  name text not null check (length(trim(name)) > 0),
  player_a uuid not null references public.players (id),
  player_b uuid not null references public.players (id),
  check (player_a <> player_b)
);

create or replace function app_private.teams_guard()
returns trigger language plpgsql as $$
declare
  other text;
begin
  select t.name into other from public.teams t
  where t.id <> new.id and (new.player_a in (t.player_a, t.player_b) or new.player_b in (t.player_a, t.player_b));
  if found then
    raise exception 'A golfer can be on only one team (already on %).', other using errcode = 'unique_violation';
  end if;
  if tg_op = 'UPDATE' and (new.player_a <> old.player_a or new.player_b <> old.player_b) and exists (
    select 1 from public.cards c where c.team_id = new.id
  ) then
    raise exception 'Teams stay together for all 5 events once play has started.';
  end if;
  return new;
end;
$$;
create trigger teams_guard before insert or update on public.teams
  for each row execute function app_private.teams_guard();

-- ---------------------------------------------------------------------------
-- Events: the five fixed formats
-- ---------------------------------------------------------------------------
create table public.events (
  id uuid primary key default gen_random_uuid(),
  season_year int not null,
  event_number smallint not null check (event_number between 1 and 5),
  format text not null,
  name text not null,
  -- All teams play the same course, tees and simulator settings.
  course_name text not null default '',
  tees text not null default '',
  par smallint[] check (par is null or array_length(par, 1) = 18),
  sim_settings jsonb not null default '{"green_speed":"","fairway_firmness":"","wind":"","putting":"","mulligans":""}',
  status text not null default 'draft' check (status in ('draft', 'locked', 'published')),
  locked_at timestamptz,
  published_at timestamptz,
  unique (season_year, event_number),
  constraint official_format check (
    (event_number, format) in ((1, 'scramble'), (2, 'alt_shot'), (3, 'stroke_aggregate'), (4, 'best_ball'), (5, 'match_play'))
  )
);

create or replace function app_private.events_guard()
returns trigger language plpgsql as $$
begin
  if app_private.in_workflow() then
    return new;
  end if;
  if new.status is distinct from old.status or new.locked_at is distinct from old.locked_at
     or new.published_at is distinct from old.published_at then
    raise exception 'Use Lock, Unlock or Publish to change an event''s status.';
  end if;
  if old.status <> 'draft' and (
       new.course_name is distinct from old.course_name or new.tees is distinct from old.tees
    or new.par is distinct from old.par or new.sim_settings is distinct from old.sim_settings
    or new.format is distinct from old.format or new.event_number is distinct from old.event_number
    or new.season_year is distinct from old.season_year) then
    raise exception 'This event''s setup is locked. Unlock it before changing the course, tees or simulator settings.';
  end if;
  return new;
end;
$$;
create trigger events_guard before update on public.events
  for each row execute function app_private.events_guard();

-- ---------------------------------------------------------------------------
-- Each team's own round for each event
-- ---------------------------------------------------------------------------
create table public.team_rounds (
  event_id uuid not null references public.events (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete cascade,
  play_date date,
  start_time time,
  status text not null default 'scheduled' check (status in ('scheduled', 'submitted')),
  submitted_at timestamptz,
  primary key (event_id, team_id)
);

create or replace function app_private.team_rounds_guard()
returns trigger language plpgsql as $$
begin
  if app_private.in_workflow() then
    return new;
  end if;
  if tg_op = 'UPDATE' and (new.status is distinct from old.status or new.submitted_at is distinct from old.submitted_at) then
    raise exception 'Use Submit or Reopen to change a team''s round.';
  end if;
  if tg_op = 'UPDATE' and (select status from public.events where id = new.event_id) = 'published' then
    raise exception 'Results are published; this event can no longer be rescheduled.';
  end if;
  return new;
end;
$$;
create trigger team_rounds_guard before insert or update on public.team_rounds
  for each row execute function app_private.team_rounds_guard();

-- ---------------------------------------------------------------------------
-- Entry fees: $20 per golfer. Who has paid is commissioner-only; the pot total is public.
-- ---------------------------------------------------------------------------
create table public.fees (
  player_id uuid primary key references public.players (id) on delete cascade,
  paid boolean not null default false,
  paid_at timestamptz
);

create or replace function public.paid_count()
returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from public.fees where paid;
$$;
