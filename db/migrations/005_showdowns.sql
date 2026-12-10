-- Showdowns: head-to-head matchups inside an event (e.g. Team 1 vs Team 2), for bragging rights.
-- They don't change championship points. The team with the better event score wins its showdown.
-- Each team's score shows live once its round is submitted (match play waits for all four teams,
-- since a match play score depends on the other teams' rounds).
-- The website applies this to an existing database by itself; it is safe to run more than once.

create table if not exists public.showdowns (
  event_id uuid not null references public.events (id) on delete cascade,
  team_x uuid not null references public.teams (id),
  team_y uuid not null references public.teams (id),
  slot smallint not null default 1,
  primary key (event_id, team_x, team_y),
  check (team_x <> team_y)
);

create or replace function app_private.showdowns_guard()
returns trigger language plpgsql as $fn$
declare
  ev uuid := coalesce(new.event_id, old.event_id);
begin
  if (select status from public.events where id = ev) = 'published' then
    raise exception 'Results are published. Unpublish the event to change its showdowns.';
  end if;
  if tg_op = 'INSERT' and exists (
    select 1 from public.showdowns d where d.event_id = new.event_id
      and (new.team_x in (d.team_x, d.team_y) or new.team_y in (d.team_x, d.team_y))) then
    raise exception 'A team can only be in one showdown per event.';
  end if;
  return coalesce(new, old);
end;
$fn$;
drop trigger if exists showdowns_guard on public.showdowns;
create trigger showdowns_guard before insert or update or delete on public.showdowns
  for each row execute function app_private.showdowns_guard();

-- Replace an event's showdowns in one go. p_pairs: [{"team_x": uuid, "team_y": uuid}, ...]
create or replace function app_private.set_showdowns(p_event uuid, p_pairs jsonb)
returns void language plpgsql as $fn$
begin
  delete from public.showdowns where event_id = p_event;
  insert into public.showdowns (event_id, team_x, team_y, slot)
  select p_event, (x ->> 'team_x')::uuid, (x ->> 'team_y')::uuid, n
  from jsonb_array_elements(p_pairs) with ordinality as a(x, n) order by n;
end;
$fn$;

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

insert into app_private.schema_version (version) values (5) on conflict do nothing;
