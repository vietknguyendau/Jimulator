-- Editable events and 9-hole events.
-- The commissioner can edit an event's name, course, tees, par and simulator settings at any
-- time (to fix a mistake even after teams have played), and its format and number of holes
-- (9 or 18) while the event is still unlocked (no scorecards yet). A 9-hole event uses holes
-- 1–9 of the scorecard. Also moves an untouched league to the official five events:
-- Event 3 becomes 9-hole stroke play, Event 5 the 9-hole Scramble Championship.
-- The website applies this to an existing database by itself; it is safe to run more than once.

create table if not exists app_private.schema_version (version int primary key, applied_at timestamptz not null default now());

alter table public.events add column if not exists holes smallint not null default 18;
alter table public.events drop constraint if exists events_holes_check;
alter table public.events add constraint events_holes_check check (holes in (9, 18));

alter table public.events drop constraint if exists official_format;
alter table public.events drop constraint if exists events_format_check;
alter table public.events add constraint events_format_check
  check (format in ('scramble', 'alt_shot', 'stroke_aggregate', 'best_ball', 'match_play'));

create or replace function app_private.events_guard()
returns trigger language plpgsql as $fn$
begin
  if app_private.in_workflow() then
    return new;
  end if;
  if new.status is distinct from old.status or new.locked_at is distinct from old.locked_at
     or new.published_at is distinct from old.published_at then
    raise exception 'Use Lock, Unlock or Publish to change an event''s status.';
  end if;
  if new.event_number is distinct from old.event_number or new.season_year is distinct from old.season_year then
    raise exception 'An event''s number and season can''t be changed.';
  end if;
  if old.status <> 'draft' and (new.format is distinct from old.format or new.holes is distinct from old.holes) then
    raise exception 'The format and number of holes can only be changed before the event is locked. Unlock it first (only possible before any scores are entered).';
  end if;
  if trim(new.name) = '' then
    raise exception 'Give the event a name.';
  end if;
  return new;
end;
$fn$;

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
  if exists (select 1 from unnest(new.hole_scores) with ordinality u(h, i) where u.i > ev.holes and u.h is not null) then
    raise exception 'This event is % holes.', ev.holes;
  end if;
  if new.status = 'completed' and holes <> ev.holes then
    raise exception 'A completed round needs all % holes.', ev.holes;
  end if;
  if new.status = 'dna' and holes > 0 then
    raise exception 'A golfer or team that did not play can''t have hole scores.';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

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
        and c.status = 'completed' and (select count(*) from unnest(c.hole_scores) h where h is not null) = ev.holes;
  elsif ev.format = 'stroke_aggregate' then
    return query
      select t.id, t.team_number,
             case when count(*) filter (where c.status = 'completed'
                    and (select count(*) from unnest(c.hole_scores) h where h is not null) = ev.holes) = 2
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
             case when (select count(*) from holes h where h.team_id = t.id) = ev.holes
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
               c.status = 'completed' and (select count(*) from unnest(c.hole_scores) h where h is not null) = ev.holes as done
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

create or replace function app_private.snapshot(p_commissioner boolean)
returns jsonb language sql stable as $$
  with published as (select id from public.events where status = 'published')
  select jsonb_build_object(
    'settings', (select jsonb_build_object(
        'league_name', league_name, 'season_year', season_year, 'entry_fee', entry_fee,
        'payout_note', payout_note, 'time_zone', time_zone) from public.league_settings where id = 1),
    'players', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'handicap_index', handicap_index) order by name)
        from public.players), '[]'),
    'teams', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'team_number', team_number, 'name', name,
        'player_a', player_a, 'player_b', player_b) order by team_number) from public.teams), '[]'),
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'season_year', season_year, 'event_number', event_number,
        'format', format, 'holes', holes, 'name', name, 'course_name', course_name, 'tees', tees, 'par', par, 'sim_settings', sim_settings,
        'status', status, 'locked_at', locked_at, 'published_at', published_at) order by season_year, event_number)
        from public.events), '[]'),
    'rounds', coalesce((select jsonb_agg(jsonb_build_object('event_id', event_id, 'team_id', team_id,
        'play_date', play_date::text, 'start_time', to_char(start_time, 'HH24:MI'), 'status', status, 'submitted_at', submitted_at))
        from public.team_rounds), '[]'),
    'cards', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'event_id', event_id, 'team_id', team_id, 'player_id', player_id,
        'hole_scores', hole_scores, 'status', status, 'updated_at', updated_at))
        from public.cards c where p_commissioner or c.event_id in (select id from published)), '[]'),
    'pairings', coalesce((select jsonb_agg(jsonb_build_object('event_id', event_id, 'team_x', team_x, 'team_y', team_y, 'swap', swap))
        from public.pairings), '[]'),
    'tieOrders', coalesce((select jsonb_agg(jsonb_build_object('event_id', event_id, 'team_id', team_id, 'tiebreak', tiebreak))
        from public.tie_orders o where p_commissioner or o.event_id in (select id from published)), '[]'),
    'results', coalesce((select jsonb_agg(jsonb_build_object('event_id', event_id, 'team_id', team_id, 'position', position,
        'score', score, 'points', points, 'completed', completed, 'tied', tied)) from public.event_results), '[]'),
    'fees', case when p_commissioner then coalesce((select jsonb_agg(jsonb_build_object('player_id', player_id, 'paid', paid,
        'paid_at', paid_at)) from public.fees), '[]') else '[]' end,
    'paidCount', (select count(*) from public.fees where paid)
  );
$$;

-- An untouched league moves to the official five events.
update public.events set holes = 9, name = 'Event 3 – 9-Hole Individual Stroke Play (Combined Team Score)'
  where event_number = 3 and status = 'draft' and format = 'stroke_aggregate' and holes = 18;
delete from public.pairings p using public.events e
  where p.event_id = e.id and e.event_number = 5 and e.status = 'draft' and e.format = 'match_play';
update public.events set format = 'scramble', holes = 9, name = 'Event 5 – 9-Hole Scramble Championship'
  where event_number = 5 and status = 'draft' and format = 'match_play';
update public.events set name = 'Event 1 – 18-Hole 2-Person Scramble' where event_number = 1 and name = 'Event 1 – 2-Person Scramble';
update public.events set name = 'Event 2 – 18-Hole Alternate Shot' where event_number = 2 and name = 'Event 2 – Alternate Shot (Foursomes)';
update public.events set name = 'Event 4 – 18-Hole 2-Person Best Ball' where event_number = 4 and name = 'Event 4 – 2-Person Best Ball';

insert into app_private.schema_version (version) values (4) on conflict do nothing;
