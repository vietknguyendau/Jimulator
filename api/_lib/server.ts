// The website's server: the only thing that talks to the database.
// Public visitors get the league with scores hidden until results are published;
// the commissioner signs in with email + password and gets a session cookie.
// Used by the Vercel functions in /api (with Neon) and by the tests (with PGlite).
import { createHash, randomBytes } from 'node:crypto';
import { UPGRADES } from './upgrades.js';

export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

export const COOKIE = 'jim_session';
const MAX_AGE = 180 * 24 * 60 * 60;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
const fail = (message: string, status = 400) => json({ error: message }, status);

function readCookie(req: Request, name: string): string | null {
  const raw = req.headers.get('cookie') ?? '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function sessionCookie(token: string, req: Request) {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${MAX_AGE}${secure}`;
}
const clearCookie = () => `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;

/** Postgres errors raised by the league's rules have messages written for the commissioner. */
function dbMessage(e: unknown): string | null {
  const err = e as { code?: string; message?: string };
  if (!err?.message) return null;
  // P0001 = raise exception; 23xxx = constraint violations; 22xxx = bad input.
  if (err.code === 'P0001' || /^2[23]/.test(err.code ?? '')) return err.message;
  return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (x: unknown, what = 'id') => {
  if (typeof x !== 'string' || !UUID.test(x)) throw new BadRequest(`Invalid ${what}.`);
  return x;
};
const str = (x: unknown, what: string, max = 200) => {
  if (typeof x !== 'string' || x.length > max) throw new BadRequest(`Invalid ${what}.`);
  return x;
};
const optNum = (x: unknown, what: string) => {
  if (x == null || x === '') return null;
  if (typeof x !== 'number' || !Number.isFinite(x)) throw new BadRequest(`Invalid ${what}.`);
  return x;
};
class BadRequest extends Error {}

const FORMAT_NAMES: Record<string, string> = {
  scramble: '2-Person Scramble',
  alt_shot: 'Alternate Shot',
  stroke_aggregate: 'Individual Stroke Play',
  best_ball: '2-Person Best Ball',
  match_play: 'Individual Match Play Championship',
};
const FORMATS = Object.keys(FORMAT_NAMES);

/** Usernames: 3–60 characters, letters, numbers and . _ - @ (an email works too). Stored lowercase. */
const username = (x: unknown) => {
  const u = typeof x === 'string' ? x.trim().toLowerCase() : '';
  if (!/^[a-z0-9._@+-]{3,60}$/.test(u)) throw new BadRequest('Usernames are 3–60 characters: letters, numbers, and . _ - @');
  return u;
};
const newPassword = (x: unknown) => {
  if (typeof x !== 'string' || x.length < 8) throw new BadRequest('Use at least 8 characters for the password.');
  if (x.length > 200) throw new BadRequest('That password is too long.');
  return x;
};

function checkHoles(holes: unknown, status: unknown) {
  if (!Array.isArray(holes) || holes.length !== 18) throw new BadRequest('A round has 18 holes.');
  for (const h of holes) if (h != null && (!Number.isInteger(h) || h < 1 || h > 20)) throw new BadRequest('Hole scores must be 1–20 strokes.');
  if (!['pending', 'completed', 'dnf', 'dna'].includes(status as string)) throw new BadRequest('Invalid status.');
  return holes as (number | null)[];
}

/**
 * Bring an existing database up to date: runs each embedded migration that hasn't been applied yet,
 * one DO block each (a single statement), under an advisory lock so two servers can't race.
 */
export async function upgrade(db: Db): Promise<number[]> {
  const applied: number[] = [];
  for (const m of UPGRADES) {
    const [row] = await db.query<{ done: boolean }>(
      `select to_regclass('app_private.schema_version') is not null
         and exists (select 1 from app_private.schema_version where version = $1) as done`,
      [m.version],
    ).catch(() => [{ done: false }]);
    if (row?.done) continue;
    await db.query(`do $upgrade$
begin
  perform pg_advisory_xact_lock(727274);
  create table if not exists app_private.schema_version (version int primary key, applied_at timestamptz not null default now());
  if not exists (select 1 from app_private.schema_version where version = ${Number(m.version)}) then
    execute ${dollar(m.sql)};
    insert into app_private.schema_version (version) values (${Number(m.version)}) on conflict do nothing;
  end if;
end
$upgrade$`);
    applied.push(m.version);
  }
  return applied;
}
const dollar = (sql: string) => {
  let tag = '$m$';
  for (let i = 0; sql.includes(tag); i++) tag = `$m${i}$`;
  return `${tag}${sql}${tag}`;
};

export function makeServer(db: Db) {
  async function commissioner(req: Request): Promise<{ email: string; tokenHash: string } | null> {
    const token = readCookie(req, COOKIE);
    if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
    const tokenHash = sha256(token);
    const [row] = await db.query<{ email: string | null }>('select app_private.session_email($1) as email', [tokenHash]);
    return row?.email ? { email: row.email, tokenHash } : null;
  }

  async function guarded(run: () => Promise<Response>): Promise<Response> {
    try {
      return await run();
    } catch (e) {
      if (e instanceof BadRequest) return fail(e.message);
      const msg = dbMessage(e);
      if (msg) return fail(msg);
      console.error(e);
      return fail('Something went wrong on the server. Try again.', 500);
    }
  }

  const needsJson = (req: Request) =>
    req.method === 'POST' && !(req.headers.get('content-type') ?? '').includes('application/json')
      ? fail('Expected JSON.', 415)
      : null;

  /** GET /api/league — the whole league for whoever is asking. */
  async function league(req: Request): Promise<Response> {
    return guarded(async () => {
      const who = await commissioner(req);
      const [row] = await db.query<{ s: unknown }>('select app_private.snapshot($1) as s', [!!who]);
      const s = typeof row.s === 'string' ? JSON.parse(row.s) : row.s;
      return json({ snapshot: s, commissioner: who?.email ?? null });
    });
  }

  /** GET /api/auth — who is signed in. POST {op: signin | signout | password}. */
  async function auth(req: Request): Promise<Response> {
    if (req.method === 'GET') {
      return guarded(async () => {
        const who = await commissioner(req);
        if (!who) {
          const [n] = await db.query<{ n: number }>('select count(*)::int as n from public.commissioners');
          return json({ email: null, setup: n.n === 0 });
        }
        const logins = await db.query<{ id: string; username: string; created_at: string }>(
          'select id, email as username, created_at from public.commissioners order by created_at',
        );
        return json({ email: who.email, setup: false, logins: logins.map((l) => ({ ...l, you: l.username === who.email })) });
      });
    }
    const bad = needsJson(req);
    if (bad) return bad;
    return guarded(async () => {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      if (body.op === 'signin') {
        const token = randomBytes(32).toString('hex');
        const [r] = await db.query<{ s: string }>('select app_private.sign_in($1, $2, $3) as s', [
          str(body.username ?? body.email, 'username', 320), str(body.password, 'password', 200), sha256(token),
        ]);
        if (r.s === 'locked') return fail('Too many wrong passwords. Try again in 15 minutes.', 429);
        if (r.s !== 'ok') return fail('Wrong username or password.', 401);
        return json({ ok: true }, 200, { 'set-cookie': sessionCookie(token, req) });
      }
      if (body.op === 'setup') {
        const u = username(body.username);
        const pw = newPassword(body.password);
        const made = await db.query(
          `insert into public.commissioners (email, password_hash)
           select $1, crypt($2, gen_salt('bf')) where not exists (select 1 from public.commissioners) returning id`,
          [u, pw],
        );
        if (!made.length) return fail('The first login has already been created. Sign in instead.', 409);
        const token = randomBytes(32).toString('hex');
        await db.query('select app_private.sign_in($1, $2, $3)', [u, pw, sha256(token)]);
        return json({ ok: true }, 200, { 'set-cookie': sessionCookie(token, req) });
      }
      if (body.op === 'signout') {
        const who = await commissioner(req);
        if (who) await db.query('select app_private.sign_out($1)', [who.tokenHash]);
        return json({ ok: true }, 200, { 'set-cookie': clearCookie() });
      }
      if (body.op === 'password') {
        const who = await commissioner(req);
        if (!who) return fail('Sign in first.', 401);
        const [r] = await db.query<{ s: string }>('select app_private.change_password($1, $2, $3) as s', [
          who.tokenHash, str(body.current, 'password'), str(body.next, 'new password'),
        ]);
        if (r.s === 'wrong') return fail('Your current password is wrong.');
        if (r.s === 'short') return fail('Use at least 8 characters for the new password.');
        return json({ ok: true });
      }
      return fail('Unknown request.');
    });
  }

  /** POST /api/action {action, args} — commissioner only. */
  async function action(req: Request): Promise<Response> {
    const bad = needsJson(req);
    if (bad) return bad;
    if (req.method !== 'POST') return fail('Use POST.', 405);
    return guarded(async () => {
      const me = await commissioner(req);
      if (!me) return fail('Only the commissioner can do that.', 401);
      const { action: name, args = {} } = (await req.json().catch(() => ({}))) as { action?: string; args?: Record<string, unknown> };
      const a = args as Record<string, unknown>;
      const run = (sql: string, params: unknown[]) => db.query(sql, params);
      switch (name) {
        case 'updateSettings': {
          const fee = optNum(a.entry_fee, 'entry fee');
          if (fee != null && fee < 0) throw new BadRequest('Enter a valid entry fee.');
          await run(
            `update public.league_settings set league_name = coalesce($1, league_name), entry_fee = coalesce($2, entry_fee),
               payout_note = coalesce($3, payout_note), updated_at = now() where id = 1`,
            [a.league_name == null ? null : str(a.league_name, 'league name'), fee, a.payout_note == null ? null : str(a.payout_note, 'payout note', 1000)],
          );
          break;
        }
        case 'savePlayer': {
          const name2 = str(a.name, 'name', 60).trim();
          if (!name2) throw new BadRequest('Enter a name.');
          await run('update public.players set name = $2, handicap_index = $3 where id = $1', [uuid(a.id), name2, optNum(a.handicap_index, 'handicap')]);
          break;
        }
        case 'saveTeam': {
          const name2 = str(a.name, 'team name', 60).trim();
          if (!name2) throw new BadRequest('Give the team a name.');
          await run('update public.teams set name = $2, player_a = $3, player_b = $4 where id = $1', [uuid(a.id), name2, uuid(a.player_a), uuid(a.player_b)]);
          break;
        }
        case 'setFee':
          await run('select app_private.set_fee($1, $2)', [uuid(a.player_id), a.paid === true]);
          break;
        case 'updateEvent': {
          const p = (a.patch ?? {}) as Record<string, unknown>;
          const sets: string[] = [];
          const vals: unknown[] = [uuid(a.event_id)];
          const add = (col: string, v: unknown, cast = '') => {
            vals.push(v);
            sets.push(`${col} = $${vals.length}${cast}`);
          };
          let fmt: string | null = null;
          let holes: number | null = null;
          if ('format' in p) {
            if (typeof p.format !== 'string' || !FORMATS.includes(p.format)) throw new BadRequest('Choose a format.');
            fmt = p.format;
            add('format', fmt);
          }
          if ('holes' in p) {
            if (p.holes !== 9 && p.holes !== 18) throw new BadRequest('An event is 9 or 18 holes.');
            holes = p.holes;
            add('holes', holes);
          }
          if ((fmt || holes) && !('name' in p)) {
            const [ev] = await db.query<{ event_number: number; format: string; holes: number }>('select event_number, format, holes from public.events where id = $1', [vals[0]]);
            if (ev) add('name', `Event ${ev.event_number} – ${holes ?? ev.holes}-Hole ${FORMAT_NAMES[fmt ?? ev.format]}`);
          }
          if ('name' in p) {
            const nm = str(p.name, 'name').trim();
            if (!nm) throw new BadRequest('Give the event a name.');
            add('name', nm);
          }
          if ('course_name' in p) add('course_name', str(p.course_name, 'course'));
          if ('tees' in p) add('tees', str(p.tees, 'tees', 60));
          if ('par' in p) {
            if (p.par != null && (!Array.isArray(p.par) || p.par.length !== 18 || p.par.some((x) => x != null && (!Number.isInteger(x) || x < 3 || x > 6)))) {
              throw new BadRequest('Par must be 3–6 for each hole.');
            }
            add('par', p.par, '::smallint[]');
          }
          if ('sim_settings' in p) {
            const s = p.sim_settings as Record<string, unknown>;
            const keys = ['green_speed', 'fairway_firmness', 'wind', 'putting', 'mulligans'];
            add('sim_settings', JSON.stringify(Object.fromEntries(keys.map((k) => [k, str(s?.[k] ?? '', k, 100)]))), '::jsonb');
          }
          if (sets.length) await run(`update public.events set ${sets.join(', ')} where id = $1`, vals);
          break;
        }
        case 'scheduleRound': {
          const date = a.date == null ? null : str(a.date, 'date', 10);
          const time = a.time == null ? null : str(a.time, 'time', 5);
          if (date != null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequest('Enter a valid date.');
          if (time != null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new BadRequest('Enter a valid start time.');
          await run('update public.team_rounds set play_date = $3::date, start_time = $4::time where event_id = $1 and team_id = $2', [uuid(a.event_id), uuid(a.team_id), date, time]);
          break;
        }
        case 'setPairing':
          await run('select app_private.set_pairing($1, $2, $3, $4)', [uuid(a.event_id), uuid(a.team_x), uuid(a.team_y), a.swap === true]);
          break;
        case 'saveCard': {
          const gt = a.gross_total == null ? null : a.gross_total;
          if (gt != null && (typeof gt !== 'number' || !Number.isInteger(gt))) throw new BadRequest('Enter the total as a whole number.');
          await run('update public.cards set hole_scores = $2::smallint[], status = $3, gross_total = $4 where id = $1', [uuid(a.card_id), checkHoles(a.holes, a.status), a.status, gt]);
          break;
        }
        case 'setShowdowns': {
          if (!Array.isArray(a.pairs) || a.pairs.length > 4) throw new BadRequest('Invalid showdowns.');
          const pairs = a.pairs.map((p: Record<string, unknown>) => ({ team_x: uuid(p.team_x, 'team'), team_y: uuid(p.team_y, 'team') }));
          const seen = new Set<string>();
          for (const p of pairs) {
            if (p.team_x === p.team_y) throw new BadRequest("A team can't face itself.");
            for (const t of [p.team_x, p.team_y]) {
              if (seen.has(t)) throw new BadRequest('A team can only be in one showdown per event.');
              seen.add(t);
            }
          }
          await run('select app_private.set_showdowns($1, $2::jsonb)', [uuid(a.event_id), JSON.stringify(pairs)]);
          break;
        }
        case 'setTieOrder': {
          if (!Array.isArray(a.order)) throw new BadRequest('Invalid ruling.');
          const order = a.order.map((o: Record<string, unknown>) => ({ team_id: uuid(o.team_id), tiebreak: optNum(o.tiebreak, 'place') }));
          await run('select app_private.set_tie_order($1, $2::jsonb)', [uuid(a.event_id), JSON.stringify(order)]);
          break;
        }
        case 'lockEvent':
        case 'unlockEvent':
        case 'publishEvent':
        case 'unpublishEvent': {
          const fn = { lockEvent: 'lock_event_core', unlockEvent: 'unlock_event_core', publishEvent: 'publish_event_core', unpublishEvent: 'unpublish_event_core' }[name];
          await run(`select app_private.${fn}($1)`, [uuid(a.event_id)]);
          break;
        }
        case 'submitRound':
        case 'reopenRound':
          await run(`select app_private.${name === 'submitRound' ? 'submit_round_core' : 'reopen_round_core'}($1, $2)`, [uuid(a.event_id), uuid(a.team_id)]);
          break;
        case 'addLogin': {
          const u = username(a.username);
          const [dupe] = await db.query('select 1 from public.commissioners where email = $1', [u]);
          if (dupe) throw new BadRequest(`There's already a login called ${u}.`);
          await run(`insert into public.commissioners (email, password_hash) values ($1, crypt($2, gen_salt('bf')))`, [u, newPassword(a.password)]);
          break;
        }
        case 'removeLogin': {
          const id = uuid(a.id);
          const [row] = await db.query<{ email: string }>('select email from public.commissioners where id = $1', [id]);
          if (!row) throw new BadRequest('That login no longer exists.');
          if (row.email === me.email) throw new BadRequest("You can't remove your own login. Ask another commissioner to do it.");
          await run('delete from public.commissioners where id = $1', [id]);
          break;
        }
        case 'resetLoginPassword': {
          const id = uuid(a.id);
          await run(`update public.commissioners set password_hash = crypt($2, gen_salt('bf')) where id = $1`, [id, newPassword(a.password)]);
          await run(`delete from app_private.sessions where commissioner_id = $1 and token_hash <> $2`, [id, me.tokenHash]);
          break;
        }
        default:
          return fail('Unknown action.');
      }
      return json({ ok: true });
    });
  }

  return { league, auth, action };
}
