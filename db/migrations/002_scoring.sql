-- JIMULATOR 2v2 Sim Golf League — scoring
-- 18-hole gross scorecards (no handicaps), Event 5 match pairings, the commissioner's
-- tie rulings, and official results: 10 / 7 / 5 / 3 points to the team by finishing position.
-- src/lib/league.ts implements the same rules for the app; tests/db.test.ts checks they agree.
-- The website's server checks the commissioner's session before calling any of these.

-- ---------------------------------------------------------------------------
-- Scorecards: one per team (scramble, alternate shot) or one per golfer
-- (stroke play, best ball, match play). Private until the event is published.
-- ---------------------------------------------------------------------------
create table public.cards (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id) on delete cascade,
  team_id uuid not null references public.teams (id),
  player_id uuid references public.players (id),
  hole_scores smallint[] not null default array_fill(null::smallint, array[18]),
  status text not null default 'pending' check (status in ('pending', 'completed', 'dnf', 'dna')),
  updated_at timestamptz not null default now(),
  constraint eighteen_holes check (array_length(hole_scores, 1) = 18),
  constraint sane_hole_scores check (1 <= all (hole_scores) and 20 >= all (hole_scores))
);
create unique index cards_one_per_slot on public.cards (event_id, team_id, coalesce(player_id, '00000000-0000-0000-0000-000000000000'));

create or replace function app_private.cards_guard()
returns trigger language plpgsql as $$
declare
  ev public.events;
  rnd public.team_rounds;
  holes int;
begin
  if tg_op = 'INSERT' and not app_private.in_workflow() then
    raise exception 'Scorecards are created when the event is locked.';
  end if;
  select * into ev from public.events where id = new.event_id;
  select * into rnd from public.team_rounds where event_id = new.event_id and team_id = new.team_id;
  if not app_private.in_workflow() then
    if new.event_id <> old.event_id or new.team_id <> old.team_id or new.player_id is distinct from old.player_id then
      raise exception 'A scorecard can''t move to another event, team or golfer.';
    end if;
    if ev.status = 'published' then
      raise exception 'Results are published. Unpublish the event to correct a score.';
    end if;
    if rnd.status = 'submitted' then
      raise exception 'This team''s round is submitted. Reopen it to change a score.';
    end if;
  end if;
  select count(*) into holes from unnest(new.hole_scores) h where h is not null;
  if new.status = 'completed' and holes <> 18 then
    raise exception 'A completed round needs all 18 holes.';
  end if;
  if new.status = 'dna' and holes > 0 then
    raise exception 'A golfer or team that did not play can''t have hole scores.';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger cards_guard before insert or update on public.cards
  for each row execute function app_private.cards_guard();

-- ---------------------------------------------------------------------------
-- Event 5 pairings: for each pair of teams, A vs A and B vs B (swap = false),
-- or A vs B and B vs A (swap = true). Set by the commissioner before locking.
-- ---------------------------------------------------------------------------
create table public.pairings (
  event_id uuid not null references public.events (id) on delete cascade,
  team_x uuid not null references public.teams (id),
  team_y uuid not null references public.teams (id),
  swap boolean not null default false,
  primary key (event_id, team_x, team_y),
  check (team_x <> team_y)
);

create or replace function app_private.pairings_guard()
returns trigger language plpgsql as $$
begin
  if not app_private.in_workflow() and (select status from public.events where id = coalesce(new.event_id, old.event_id)) <> 'draft' then
    raise exception 'Unlock the event before changing the match pairings.';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger pairings_guard before insert or update or delete on public.pairings
  for each row execute function app_private.pairings_guard();

-- ---------------------------------------------------------------------------
-- The commissioner's ruling for teams tied in an event (lower = finishes ahead)
-- ---------------------------------------------------------------------------
create table public.tie_orders (
  event_id uuid not null references public.events (id) on delete cascade,
  team_id uuid not null references public.teams (id),
  tiebreak smallint not null check (tiebreak between 1 and 4),
  primary key (event_id, team_id)
);

create or replace function app_private.tie_orders_guard()
returns trigger language plpgsql as $$
begin
  if not app_private.in_workflow() and (select status from public.events where id = coalesce(new.event_id, old.event_id)) = 'published' then
    raise exception 'Unpublish the event before changing a tiebreak ruling.';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger tie_orders_guard before insert or update or delete on public.tie_orders
  for each row execute function app_private.tie_orders_guard();

-- ---------------------------------------------------------------------------
-- Official results: one row per team per published event
-- ---------------------------------------------------------------------------
create table public.event_results (
  event_id uuid not null references public.events (id) on delete cascade,
  team_id uuid not null references public.teams (id),
  position smallint not null check (position between 1 and 4),
  score numeric(6, 1),
  points smallint not null,
  completed boolean not null,
  tied boolean not null default false,
  primary key (event_id, team_id)
);

-- ---------------------------------------------------------------------------
-- Workflow
-- ---------------------------------------------------------------------------

-- Lock the setup (same course, tees and settings for every team) and create the scorecards.
create or replace function app_private.lock_event_core(p_event uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  ev public.events;
begin
  perform set_config('jimulator.workflow', 'on', true);
  select * into ev from public.events where id = p_event for update;
  if not found then raise exception 'Event not found.'; end if;
  if ev.status <> 'draft' then raise exception 'This event is already locked.'; end if;
  if trim(ev.course_name) = '' or trim(ev.tees) = '' then
    raise exception 'Choose the course and tees before locking.';
  end if;
  if (select count(*) from public.teams) <> 4 then
    raise exception 'The league needs its 4 teams before an event can be locked.';
  end if;
  if ev.format in ('scramble', 'alt_shot') then
    insert into public.cards (event_id, team_id) select p_event, t.id from public.teams t on conflict do nothing;
  else
    insert into public.cards (event_id, team_id, player_id)
    select p_event, t.id, p.pid from public.teams t cross join lateral (values (t.player_a), (t.player_b)) as p(pid)
    on conflict do nothing;
  end if;
  insert into public.team_rounds (event_id, team_id) select p_event, t.id from public.teams t on conflict do nothing;
  update public.events set status = 'locked', locked_at = now() where id = p_event;
end;
$$;

-- Only before any score is entered.
create or replace function app_private.unlock_event_core(p_event uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform set_config('jimulator.workflow', 'on', true);
  if (select status from public.events where id = p_event) <> 'locked' then
    raise exception 'Only a locked event can be unlocked.';
  end if;
  if exists (
    select 1 from public.cards c where c.event_id = p_event
      and (c.status <> 'pending' or exists (select 1 from unnest(c.hole_scores) h where h is not null))
  ) then
    raise exception 'Scores have been entered, so the setup stays locked.';
  end if;
  delete from public.cards where event_id = p_event;
  update public.team_rounds set status = 'scheduled', submitted_at = null where event_id = p_event;
  update public.events set status = 'draft', locked_at = null where id = p_event;
end;
$$;

-- A team has finished: every card is completed, did not finish, or did not play.
create or replace function app_private.submit_round_core(p_event uuid, p_team uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform set_config('jimulator.workflow', 'on', true);
  if (select status from public.events where id = p_event) <> 'locked' then
    raise exception 'Lock the event before submitting scores.';
  end if;
  if exists (select 1 from public.cards where event_id = p_event and team_id = p_team and status = 'pending') then
    raise exception 'Mark every scorecard completed, did not finish, or did not play before submitting.';
  end if;
  update public.team_rounds set status = 'submitted', submitted_at = now() where event_id = p_event and team_id = p_team;
end;
$$;

create or replace function app_private.reopen_round_core(p_event uuid, p_team uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform set_config('jimulator.workflow', 'on', true);
  if (select status from public.events where id = p_event) = 'published' then
    raise exception 'Unpublish the results before reopening a team''s round.';
  end if;
  update public.team_rounds set status = 'scheduled', submitted_at = null where event_id = p_event and team_id = p_team;
end;
$$;

-- ---------------------------------------------------------------------------
-- Scoring
-- ---------------------------------------------------------------------------

-- Each team's event score: gross total (lower wins) or Event 5 match points (higher wins). Null = no complete score.
create or replace function app_private.team_scores(p_event uuid)
returns table (team_id uuid, team_number smallint, score numeric)
language plpgsql stable security definer set search_path = public as $$
declare
  ev public.events;
begin
  select * into ev from public.events where id = p_event;
  if ev.format in ('scramble', 'alt_shot') then
    return query
      select t.id, t.team_number,
             (select sum(h) from unnest(c.hole_scores) h)::numeric
      from public.teams t
      left join public.cards c on c.event_id = p_event and c.team_id = t.id and c.player_id is null
        and c.status = 'completed' and (select count(*) from unnest(c.hole_scores) h where h is not null) = 18;
  elsif ev.format = 'stroke_aggregate' then
    return query
      select t.id, t.team_number,
             case when count(*) filter (where c.status = 'completed'
                    and (select count(*) from unnest(c.hole_scores) h where h is not null) = 18) = 2
                  then sum((select sum(h) from unnest(c.hole_scores) h))::numeric end
      from public.teams t
      left join public.cards c on c.event_id = p_event and c.team_id = t.id and c.player_id is not null
      group by t.id, t.team_number;
  elsif ev.format = 'best_ball' then
    return query
      with holes as (
        select c.team_id, u.hole, min(u.g) as best
        from public.cards c
        cross join lateral unnest(c.hole_scores) with ordinality as u(g, hole)
        where c.event_id = p_event and c.player_id is not null and c.status <> 'dna' and u.g is not null
        group by c.team_id, u.hole
      )
      select t.id, t.team_number,
             case when (select count(*) from holes h where h.team_id = t.id) = 18
                  then (select sum(h.best) from holes h where h.team_id = t.id)::numeric end
      from public.teams t;
  else
    return query
      with pairs as (
        select x.id as tx, y.id as ty, x.player_a as xa, x.player_b as xb, y.player_a as ya, y.player_b as yb,
               coalesce(p.swap, false) as swap
        from public.teams x
        join public.teams y on x.team_number < y.team_number
        left join public.pairings p on p.event_id = p_event
          and ((p.team_x = x.id and p.team_y = y.id) or (p.team_x = y.id and p.team_y = x.id))
      ),
      m as (
        select tx as team_a, ty as team_b, xa as a, case when swap then yb else ya end as b from pairs
        union all
        select tx, ty, xb, case when swap then ya else yb end from pairs
      ),
      ok as (
        select c.player_id, c.hole_scores,
               c.status = 'completed' and (select count(*) from unnest(c.hole_scores) h where h is not null) = 18 as done
        from public.cards c where c.event_id = p_event and c.player_id is not null
      ),
      res as (
        select m.team_a, m.team_b,
               coalesce(ca.done, false) as da, coalesce(cb.done, false) as db,
               case when ca.done and cb.done then
                 (select sum(sign(u.hb - u.ha)) from unnest(ca.hole_scores, cb.hole_scores) as u(ha, hb)) end as margin
        from m
        left join ok ca on ca.player_id = m.a
        left join ok cb on cb.player_id = m.b
      ),
      pts as (
        select team_a as team_id,
               case when da and db then case when margin > 0 then 1.0 when margin = 0 then 0.5 else 0 end
                    when da then 1.0 else 0 end as p
        from res
        union all
        select team_b,
               case when da and db then case when margin < 0 then 1.0 when margin = 0 then 0.5 else 0 end
                    when db then 1.0 else 0 end
        from res
      )
      select t.id, t.team_number, coalesce((select sum(p) from pts where pts.team_id = t.id), 0)::numeric
      from public.teams t;
  end if;
end;
$$;

-- Rank the teams, apply the commissioner's tie rulings, award 10 / 7 / 5 / 3.
create or replace function app_private.publish_event_core(p_event uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  ev public.events;
  waiting text;
  open_tie text;
  hi boolean;
begin
  perform set_config('jimulator.workflow', 'on', true);
  select * into ev from public.events where id = p_event for update;
  if ev.status <> 'locked' then raise exception 'Only a locked event can be published.'; end if;
  select string_agg(t.name, ', ' order by t.team_number) into waiting
  from public.teams t left join public.team_rounds r on r.event_id = p_event and r.team_id = t.id
  where coalesce(r.status, 'scheduled') <> 'submitted';
  if waiting is not null then
    raise exception 'Waiting on % to finish and submit.', waiting;
  end if;
  if exists (select 1 from public.cards where event_id = p_event and status = 'pending') then
    raise exception 'Every scorecard must be marked completed, did not finish, or did not play.';
  end if;

  hi := ev.format = 'match_play';
  drop table if exists _ranked;
  create temp table _ranked on commit drop as
    select s.team_id, s.team_number, s.score,
           coalesce(s.score::text, 'none') as grp,
           o.tiebreak
    from app_private.team_scores(p_event) s
    left join public.tie_orders o on o.event_id = p_event and o.team_id = s.team_id;

  select string_agg(names, '; ') into open_tie from (
    select string_agg(t.name, ' and ' order by t.team_number) as names
    from _ranked r join public.teams t on t.id = r.team_id
    group by r.grp
    having count(*) > 1 and (count(r.tiebreak) < count(*) or count(distinct r.tiebreak) < count(*))
  ) x;
  if open_tie is not null then
    raise exception 'Tied: %. Set the tiebreak order before publishing.', open_tie;
  end if;

  delete from public.event_results where event_id = p_event;
  insert into public.event_results (event_id, team_id, position, score, points, completed, tied)
  select p_event, team_id, pos, score,
         case when score is null then 0 else (array[10, 7, 5, 3])[pos] end,
         score is not null, n > 1
  from (
    select r.*,
           row_number() over (order by r.score is null, case when hi then -r.score else r.score end, r.tiebreak, r.team_number) as pos,
           count(*) over (partition by r.grp) as n
    from _ranked r
  ) x;

  update public.events set status = 'published', published_at = now() where id = p_event;
end;
$$;

create or replace function app_private.unpublish_event_core(p_event uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform set_config('jimulator.workflow', 'on', true);
  if (select status from public.events where id = p_event) <> 'published' then
    raise exception 'This event is not published.';
  end if;
  delete from public.event_results where event_id = p_event;
  update public.events set status = 'locked', published_at = null where id = p_event;
end;
$$;
