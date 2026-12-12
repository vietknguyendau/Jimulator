-- Total-only scores: for scramble, alternate shot and stroke play, the commissioner can enter
-- a round's gross total instead of every hole. Best ball and match play still need every hole.
-- The website applies this to an existing database by itself; it is safe to run more than once.

alter table public.cards add column if not exists gross_total smallint;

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
  if new.gross_total is not null then
    if ev.format not in ('scramble', 'alt_shot', 'stroke_aggregate') then
      raise exception 'Best ball and match play are scored hole by hole, so enter every hole.';
    end if;
    if holes > 0 then
      raise exception 'Enter either a total or hole-by-hole scores, not both.';
    end if;
    if new.status <> 'completed' then
      raise exception 'A total is only for a completed round.';
    end if;
    if new.gross_total < ev.holes or new.gross_total > ev.holes * 20 then
      raise exception 'A %-hole total must be between % and %.', ev.holes, ev.holes, ev.holes * 20;
    end if;
  elsif new.status = 'completed' and holes <> ev.holes then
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
             coalesce(c.gross_total, (select sum(h) from unnest(c.hole_scores) h))::numeric
      from public.teams t
      left join public.cards c on c.event_id = p_event and c.team_id = t.id and c.player_id is null
        and c.status = 'completed'
        and (c.gross_total is not null or (select count(*) from unnest(c.hole_scores) h where h is not null) = ev.holes);
  elsif ev.format = 'stroke_aggregate' then
    return query
      select t.id, t.team_number,
             case when count(*) filter (where c.status = 'completed'
                    and (c.gross_total is not null or (select count(*) from unnest(c.hole_scores) h where h is not null) = ev.holes)) = 2
                  then sum(coalesce(c.gross_total, (select sum(h) from unnest(c.hole_scores) h)))::numeric end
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
        'hole_scores', hole_scores, 'gross_total', gross_total, 'status', status, 'updated_at', updated_at))
        from public.cards c where p_commissioner or c.event_id in (select id from published)), '[]'),
    'pairings', coalesce((select jsonb_agg(jsonb_build_object('event_id', event_id, 'team_x', team_x, 'team_y', team_y, 'swap', swap))
        from public.pairings), '[]'),
    'tieOrders', coalesce((select jsonb_agg(jsonb_build_object('event_id', event_id, 'team_id', team_id, 'tiebreak', tiebreak))
        from public.tie_orders o where p_commissioner or o.event_id in (select id from published)), '[]'),
    'showdowns', coalesce((select jsonb_agg(jsonb_build_object('event_id', event_id, 'team_x', team_x, 'team_y', team_y)
        order by event_id, slot) from public.showdowns), '[]'),
    -- Live showdown scores: a team's event score appears once its round is submitted.
    'showdownScores', coalesce((select jsonb_agg(jsonb_build_object('event_id', e.id, 'team_id', sc.team_id, 'score', sc.score))
        from public.events e
        cross join lateral app_private.team_scores(e.id) sc
        join public.team_rounds r on r.event_id = e.id and r.team_id = sc.team_id and r.status = 'submitted'
        where exists (select 1 from public.showdowns d where d.event_id = e.id and sc.team_id in (d.team_x, d.team_y))
          and (e.format <> 'match_play' or not exists (
            select 1 from public.team_rounds r2 where r2.event_id = e.id and r2.status <> 'submitted'))), '[]'),
    'results', coalesce((select jsonb_agg(jsonb_build_object('event_id', event_id, 'team_id', team_id, 'position', position,
        'score', score, 'points', points, 'completed', completed, 'tied', tied)) from public.event_results), '[]'),
    'fees', case when p_commissioner then coalesce((select jsonb_agg(jsonb_build_object('player_id', player_id, 'paid', paid,
        'paid_at', paid_at)) from public.fees), '[]') else '[]' end,
    'paidCount', (select count(*) from public.fees where paid)
  );
$$;

insert into app_private.schema_version (version) values (6) on conflict do nothing;
