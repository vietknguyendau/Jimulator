-- What the website's server calls. The server is the only thing that talks to the
-- database; it checks the commissioner's session before calling anything that changes data.

-- ---------------------------------------------------------------------------
-- The whole league in one round trip. Scores and tie rulings stay private until
-- an event is published; who has paid is commissioner-only.
-- ---------------------------------------------------------------------------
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
        'format', format, 'name', name, 'course_name', course_name, 'tees', tees, 'par', par, 'sim_settings', sim_settings,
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

-- ---------------------------------------------------------------------------
-- Commissioner sign-in. Ten wrong passwords for an email in 15 minutes locks
-- that email out for the rest of the window. Never raises on a wrong password,
-- so the failed attempt is recorded.
-- Returns 'ok', 'wrong' or 'locked'. The server makes the token and passes its hash.
-- ---------------------------------------------------------------------------
create or replace function app_private.sign_in(p_email text, p_password text, p_token_hash text)
returns text language plpgsql as $$
declare
  em text := lower(trim(coalesce(p_email, '')));
  cid uuid;
  fails int;
begin
  select count(*) into fails from app_private.login_attempts
  where email = em and not ok and at > now() - interval '15 minutes';
  if fails >= 10 then return 'locked'; end if;
  select id into cid from public.commissioners
  where email = em and password_hash = crypt(coalesce(p_password, ''), password_hash);
  insert into app_private.login_attempts (email, ok) values (em, cid is not null);
  delete from app_private.login_attempts where at < now() - interval '1 day';
  if cid is null then return 'wrong'; end if;
  insert into app_private.sessions (token_hash, commissioner_id, expires_at)
  values (p_token_hash, cid, now() + interval '180 days');
  delete from app_private.sessions where expires_at < now();
  return 'ok';
end;
$$;

-- The signed-in commissioner's email for a session, or null.
create or replace function app_private.session_email(p_token_hash text)
returns text language sql stable as $$
  select c.email from app_private.sessions s join public.commissioners c on c.id = s.commissioner_id
  where s.token_hash = p_token_hash and s.expires_at > now();
$$;

create or replace function app_private.sign_out(p_token_hash text)
returns void language sql as $$
  delete from app_private.sessions where token_hash = p_token_hash;
$$;

-- Change your own password. Signs out every other device.
create or replace function app_private.change_password(p_token_hash text, p_current text, p_new text)
returns text language plpgsql as $$
declare
  cid uuid;
begin
  select s.commissioner_id into cid from app_private.sessions s join public.commissioners c on c.id = s.commissioner_id
  where s.token_hash = p_token_hash and s.expires_at > now() and c.password_hash = crypt(coalesce(p_current, ''), c.password_hash);
  if cid is null then return 'wrong'; end if;
  if length(coalesce(p_new, '')) < 8 then return 'short'; end if;
  update public.commissioners set password_hash = crypt(p_new, gen_salt('bf')) where id = cid;
  delete from app_private.sessions where commissioner_id = cid and token_hash <> p_token_hash;
  return 'ok';
end;
$$;

-- ---------------------------------------------------------------------------
-- Small multi-step changes, done atomically
-- ---------------------------------------------------------------------------
create or replace function app_private.set_tie_order(p_event uuid, p_order jsonb)
returns void language plpgsql as $$
begin
  delete from public.tie_orders where event_id = p_event;
  insert into public.tie_orders (event_id, team_id, tiebreak)
  select p_event, (x ->> 'team_id')::uuid, (x ->> 'tiebreak')::smallint from jsonb_array_elements(p_order) x;
end;
$$;

create or replace function app_private.set_pairing(p_event uuid, p_x uuid, p_y uuid, p_swap boolean)
returns void language plpgsql as $$
begin
  update public.pairings set swap = p_swap
  where event_id = p_event and ((team_x = p_x and team_y = p_y) or (team_x = p_y and team_y = p_x));
  if not found then
    insert into public.pairings (event_id, team_x, team_y, swap) values (p_event, p_x, p_y, p_swap);
  end if;
end;
$$;

create or replace function app_private.set_fee(p_player uuid, p_paid boolean)
returns void language sql as $$
  insert into public.fees (player_id, paid, paid_at) values (p_player, p_paid, case when p_paid then now() end)
  on conflict (player_id) do update set paid = excluded.paid, paid_at = excluded.paid_at;
$$;
