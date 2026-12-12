// Runs the real database setup (db/migrations + league + demo seed) in PGlite (Postgres in WASM)
// and drives it through the same server code the Vercel functions use: the public sees only
// published scores, only a signed-in commissioner can change anything, and the database scores
// every format exactly like the app engine.
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeServer, upgrade, type Db } from '../api/_lib/server';
import { leagueSetupFile, seedDemoFile } from '../scripts/generate-sql';
import { buildDemoSnapshot, cardFor, ids } from '../src/data/demoSeed';
import { eventOutcome, teamScore, liveShowdownScores, showdownRecords, showdownState } from '../src/lib/league';
import type { Snapshot } from '../src/lib/types';

const ROOT = join(__dirname, '..');
const EMAIL = 'jim@example.com';
const PASSWORD = 'birdie-machine-9';

async function freshDb(setup: string) {
  const pg = new PGlite({ extensions: { pgcrypto } });
  const dir = join(ROOT, 'db/migrations');
  for (const f of readdirSync(dir).sort()) await pg.exec(readFileSync(join(dir, f), 'utf8'));
  await pg.exec(setup);
  await pg.query(`insert into commissioners (email, password_hash) values (lower($1), crypt($2, gen_salt('bf', 4)))`, [EMAIL, PASSWORD]);
  return pg;
}

type Client = Awaited<ReturnType<typeof connect>>;
async function connect(pg: PGlite) {
  const db: Db = { query: async (text, params = []) => (await pg.query(text, params)).rows as never[] };
  const server = makeServer(db);
  const req = (path: string, body?: unknown, cookie?: string) =>
    new Request(`https://jimulator.test${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  const signIn = async (email = EMAIL, password = PASSWORD) => server.auth(req('/api/auth', { op: 'signin', email, password }));
  const res = await signIn();
  const cookie = res.headers.get('set-cookie')!.split(';')[0];

  return {
    pg,
    server,
    req,
    signIn,
    cookie,
    snapshot: async (asCommissioner: boolean): Promise<Snapshot> =>
      (await (await server.league(req('/api/league', undefined, asCommissioner ? cookie : undefined))).json()).snapshot,
    /** Run an action as the commissioner; resolves to the error message, or null on success. */
    act: async (action: string, args: Record<string, unknown>, as: 'commissioner' | 'public' = 'commissioner') => {
      const r = await server.action(req('/api/action', { action, args }, as === 'commissioner' ? cookie : undefined));
      return r.ok ? null : ((await r.json()) as { error: string }).error;
    },
    sql: async (text: string, params: unknown[] = []) => (await pg.query<Record<string, unknown>>(text, params)).rows,
  };
}
const ok = (msg: string | null) => expect(msg).toBeNull();
const teamScoreOf = (s: Snapshot, eventNo: number, teamNo: number) =>
  teamScore(s, s.events.find((e) => e.event_number === eventNo)!, s.teams.find((t) => t.team_number === teamNo)!).score;

describe('commissioner sign-in', () => {
  let c: Client;
  beforeAll(async () => {
    c = await connect(await freshDb(leagueSetupFile()));
  }, 60_000);

  it('signs in with email + password and sets a private session cookie', async () => {
    const res = await c.signIn(' JIM@example.com ', PASSWORD);
    expect(res.status).toBe(200);
    const set = res.headers.get('set-cookie')!;
    expect(set).toMatch(/^jim_session=[0-9a-f]{64};/);
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/Secure/);
    expect(set).toMatch(/SameSite=Lax/);
    const me = await (await c.server.auth(c.req('/api/auth', undefined, set.split(';')[0]))).json();
    expect(me.email).toBe(EMAIL);
    // Only a hash of the token is stored.
    const token = set.split(';')[0].split('=')[1];
    expect((await c.sql(`select count(*)::int n from app_private.sessions where token_hash = $1`, [token])).at(0)!.n).toBe(0);
  });

  it('rejects wrong passwords and unknown emails the same way', async () => {
    expect((await c.signIn(EMAIL, 'nope')).status).toBe(401);
    expect((await c.signIn('nobody@example.com', PASSWORD)).status).toBe(401);
    expect((await (await c.server.auth(c.req('/api/auth'))).json()).email).toBeNull();
    expect((await (await c.server.auth(c.req('/api/auth', undefined, 'jim_session=' + 'a'.repeat(64)))).json()).email).toBeNull();
  });

  it('locks an email out after 10 wrong passwords', async () => {
    await c.sql(`delete from app_private.login_attempts`);
    for (let i = 0; i < 9; i++) await c.signIn(EMAIL, 'wrong');
    expect((await c.signIn(EMAIL, 'wrong')).status).toBe(401);
    const locked = await c.signIn(EMAIL, PASSWORD);
    expect(locked.status).toBe(429);
    await c.sql(`delete from app_private.login_attempts`);
    expect((await c.signIn(EMAIL, PASSWORD)).status).toBe(200);
  });

  it('refuses form posts (only JSON), and signs out', async () => {
    const form = new Request('https://jimulator.test/api/action', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: c.cookie }, body: 'action=publishEvent' });
    expect((await c.server.action(form)).status).toBe(415);
    const res = await c.signIn();
    const cookie = res.headers.get('set-cookie')!.split(';')[0];
    const out = await c.server.auth(c.req('/api/auth', { op: 'signout' }, cookie));
    expect(out.headers.get('set-cookie')).toMatch(/Max-Age=0/);
    expect((await (await c.server.auth(c.req('/api/auth', undefined, cookie))).json()).email).toBeNull();
  });

  it('changes the password and signs out other devices', async () => {
    const other = (await c.signIn()).headers.get('set-cookie')!.split(';')[0];
    const change = (current: string, next: string) => c.server.auth(c.req('/api/auth', { op: 'password', current, next }, c.cookie));
    expect((await change('wrong', 'new-password-1')).status).toBe(400);
    expect((await change(PASSWORD, 'short')).status).toBe(400);
    expect((await change(PASSWORD, 'new-password-1')).status).toBe(200);
    expect((await (await c.server.auth(c.req('/api/auth', undefined, other))).json()).email).toBeNull();
    expect((await (await c.server.auth(c.req('/api/auth', undefined, c.cookie))).json()).email).toBe(EMAIL);
    expect((await c.signIn(EMAIL, PASSWORD)).status).toBe(401);
    expect((await c.signIn(EMAIL, 'new-password-1')).status).toBe(200);
  });
});

describe('logins', () => {
  it('lets the first visitor create the first login only while there are none', async () => {
    const pg = new PGlite({ extensions: { pgcrypto } });
    for (const f of readdirSync(join(ROOT, 'db/migrations')).sort()) await pg.exec(readFileSync(join(ROOT, 'db/migrations', f), 'utf8'));
    await pg.exec(leagueSetupFile());
    const db: Db = { query: async (text, params = []) => (await pg.query(text, params)).rows as never[] };
    const server = makeServer(db);
    const post = (body: unknown, cookie?: string) =>
      server.auth(new Request('https://jimulator.test/api/auth', { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) }));
    const get = async (cookie?: string) => (await server.auth(new Request('https://jimulator.test/api/auth', { headers: cookie ? { cookie } : {} }))).json();

    expect((await get()).setup).toBe(true);
    expect((await post({ op: 'setup', username: 'j', password: 'longenough' })).status).toBe(400);
    expect((await post({ op: 'setup', username: 'Jim', password: 'short' })).status).toBe(400);
    const made = await post({ op: 'setup', username: ' Jim ', password: 'fairway-123' });
    expect(made.status).toBe(200);
    const cookie = made.headers.get('set-cookie')!.split(';')[0];
    expect(await get(cookie)).toMatchObject({ email: 'jim', setup: false, logins: [{ username: 'jim', you: true }] });
    expect((await get()).setup).toBe(false);
    expect((await post({ op: 'setup', username: 'intruder', password: 'longenough' })).status).toBe(409);
    expect((await post({ op: 'signin', username: 'JIM', password: 'fairway-123' })).status).toBe(200);
  });

  it('commissioners add, reset and remove logins, but not their own', async () => {
    const c = await connect(await freshDb(leagueSetupFile()));
    const logins = async () => (await (await c.server.auth(c.req('/api/auth', undefined, c.cookie))).json()).logins as { id: string; username: string; you: boolean }[];
    ok(await c.act('addLogin', { username: 'Viet', password: 'eagle-eagle' }));
    expect(await c.act('addLogin', { username: 'viet', password: 'eagle-eagle' })).toMatch(/already a login/);
    expect(await c.act('addLogin', { username: 'has space', password: 'eagle-eagle' })).toMatch(/Usernames/);
    expect(await c.act('addLogin', { username: 'rudy', password: 'short' })).toMatch(/8 characters/);
    expect(await c.act('addLogin', { username: 'rudy', password: 'eagle-eagle' }, 'public')).toMatch(/Only the commissioner/);
    const list = await logins();
    expect(list.map((l) => [l.username, l.you])).toEqual([[EMAIL, true], ['viet', false]]);

    const viet = (await c.server.auth(c.req('/api/auth', { op: 'signin', username: 'viet', password: 'eagle-eagle' }))).headers.get('set-cookie')!.split(';')[0];
    expect((await (await c.server.auth(c.req('/api/auth', undefined, viet))).json()).email).toBe('viet');
    ok(await c.act('resetLoginPassword', { id: list[1].id, password: 'birdie-birdie' }));
    expect((await (await c.server.auth(c.req('/api/auth', undefined, viet))).json()).email).toBeNull(); // signed out
    expect((await c.signIn('viet', 'eagle-eagle')).status).toBe(401);
    expect((await c.signIn('viet', 'birdie-birdie')).status).toBe(200);

    expect(await c.act('removeLogin', { id: list[0].id })).toMatch(/own login/);
    ok(await c.act('removeLogin', { id: list[1].id }));
    expect((await logins()).map((l) => l.username)).toEqual([EMAIL]);
    expect((await c.signIn('viet', 'birdie-birdie')).status).toBe(401);
  });
});

describe('editing events', () => {
  it('changes the format before lock, and the new format decides cards and scoring', async () => {
    const c = await connect(await freshDb(leagueSetupFile()));
    ok(await c.act('updateEvent', { event_id: ids.eid(2), patch: { format: 'best_ball', course_name: 'Bandon Dunes', tees: 'Green' } }));
    expect(await c.act('updateEvent', { event_id: ids.eid(2), patch: { format: 'bogus' } })).toMatch(/Choose a format/);
    let s = await c.snapshot(false);
    expect(s.events[1]).toMatchObject({ format: 'best_ball', holes: 18, name: 'Event 2 – 18-Hole 2-Person Best Ball', course_name: 'Bandon Dunes' });
    ok(await c.act('updateEvent', { event_id: ids.eid(2), patch: { holes: 9, name: 'Event 2 – Twilight Nine' } }));
    expect((await c.snapshot(false)).events[1]).toMatchObject({ holes: 9, name: 'Event 2 – Twilight Nine' });
    expect(await c.act('updateEvent', { event_id: ids.eid(2), patch: { holes: 12 } })).toMatch(/9 or 18/);
    expect(await c.act('updateEvent', { event_id: ids.eid(2), patch: { name: '  ' } })).toMatch(/name/);
    ok(await c.act('lockEvent', { event_id: ids.eid(2) }));
    s = await c.snapshot(true);
    expect(s.cards.filter((x) => x.event_id === ids.eid(2) && x.player_id)).toHaveLength(8); // one card per golfer
    ok(await c.act('unlockEvent', { event_id: ids.eid(2) }));
    ok(await c.act('updateEvent', { event_id: ids.eid(2), patch: { format: 'match_play' } }));
    ok(await c.act('setPairing', { event_id: ids.eid(2), team_x: ids.tid(1), team_y: ids.tid(2), swap: true }));
    expect((await c.snapshot(false)).pairings.filter((p) => p.event_id === ids.eid(2))).toHaveLength(1);
  });

  it('upgrades a database set up before this change, once, and moves it to the official events', async () => {
    const pg = new PGlite({ extensions: { pgcrypto } });
    for (const f of ['001_league.sql', '002_scoring.sql', '003_server.sql']) await pg.exec(readFileSync(join(ROOT, 'db/migrations', f), 'utf8'));
    // The league as the first Neon setup created it.
    await pg.exec(`
      insert into events (id, season_year, event_number, format, name) values
        ('${ids.eid(1)}', 2026, 1, 'scramble', 'Event 1 – 2-Person Scramble'),
        ('${ids.eid(2)}', 2026, 2, 'alt_shot', 'Event 2 – Alternate Shot (Foursomes)'),
        ('${ids.eid(3)}', 2026, 3, 'stroke_aggregate', 'Event 3 – Individual Stroke Play'),
        ('${ids.eid(4)}', 2026, 4, 'best_ball', 'Event 4 – 2-Person Best Ball'),
        ('${ids.eid(5)}', 2026, 5, 'match_play', 'Event 5 – Individual Match Play Championship');
    `);
    const db: Db = { query: async (text, params = []) => (await pg.query(text, params)).rows as never[] };
    await expect(pg.query(`update events set format = 'scramble' where event_number = 3`)).rejects.toThrow(/official_format/);
    expect(await upgrade(db)).toEqual([4, 5, 6]);
    expect(await upgrade(db)).toEqual([]);
    const rows = (await pg.query<{ format: string; holes: number; name: string }>(`select format, holes, name from events order by event_number`)).rows;
    expect(rows).toEqual([
      { format: 'scramble', holes: 18, name: 'Event 1 – 18-Hole 2-Person Scramble' },
      { format: 'alt_shot', holes: 18, name: 'Event 2 – 18-Hole Alternate Shot' },
      { format: 'stroke_aggregate', holes: 9, name: 'Event 3 – 9-Hole Individual Stroke Play (Combined Team Score)' },
      { format: 'best_ball', holes: 18, name: 'Event 4 – 18-Hole 2-Person Best Ball' },
      { format: 'scramble', holes: 9, name: 'Event 5 – 9-Hole Scramble Championship' },
    ]);
    const snap = (await pg.query<{ s: { events: { holes: number }[] } }>(`select app_private.snapshot(false) s`)).rows[0].s;
    expect(snap.events.map((e) => e.holes)).toEqual([18, 18, 9, 18, 9]);
    // A fresh setup from db/neon_setup.sql already includes it.
    const fresh = await freshDb(leagueSetupFile());
    expect(await upgrade({ query: async (t, p = []) => (await fresh.query(t, p)).rows as never[] })).toEqual([]);
  });
});

describe('total-only scores', () => {
  it('scramble and stroke play take a gross total; best ball and match play need every hole', async () => {
    const c = await connect(await freshDb(leagueSetupFile()));
    await c.sql(`update events set course_name = 'The Wilds Golf Club', tees = 'Members'`);
    const blank = Array(18).fill(null);
    // Event 1 scramble: the four totals from the first night.
    ok(await c.act('lockEvent', { event_id: ids.eid(1) }));
    let s = await c.snapshot(true);
    const totals: Record<number, number> = { 1: 75, 2: 77, 3: 78, 4: 74 };
    for (const card of s.cards.filter((x) => x.event_id === ids.eid(1))) {
      const tn = s.teams.find((t) => t.id === card.team_id)!.team_number;
      expect(await c.act('saveCard', { card_id: card.id, holes: blank, status: 'completed', gross_total: 5 })).toMatch(/between 18 and 360/);
      expect(await c.act('saveCard', { card_id: card.id, holes: [4, ...blank.slice(1)], status: 'completed', gross_total: 74 })).toMatch(/not both/);
      expect(await c.act('saveCard', { card_id: card.id, holes: blank, status: 'pending', gross_total: 74 })).toMatch(/completed round/);
      ok(await c.act('saveCard', { card_id: card.id, holes: blank, status: 'completed', gross_total: totals[tn] }));
    }
    for (let t = 1; t <= 4; t++) ok(await c.act('submitRound', { event_id: ids.eid(1), team_id: ids.tid(t) }));
    s = await c.snapshot(true);
    const out = eventOutcome(s, s.events[0]);
    expect(out.blockers).toEqual([]);
    ok(await c.act('publishEvent', { event_id: ids.eid(1) }));
    const got = (await c.snapshot(false)).results.filter((r) => r.event_id === ids.eid(1)).sort((a, b) => a.position - b.position);
    expect(got.map((r) => [r.team_id, r.score, r.points])).toEqual([[ids.tid(4), 74, 10], [ids.tid(1), 75, 7], [ids.tid(2), 77, 5], [ids.tid(3), 78, 3]]);
    expect(got.map((r) => [r.team_id, r.position, r.points])).toEqual(out.results.map((r) => [r.team_id, r.position, r.points]));

    // Event 3 (9-hole stroke play): one golfer by total, the partner hole by hole.
    ok(await c.act('lockEvent', { event_id: ids.eid(3) }));
    s = await c.snapshot(true);
    const [a, b] = s.cards.filter((x) => x.event_id === ids.eid(3) && x.team_id === ids.tid(1));
    ok(await c.act('saveCard', { card_id: a.id, holes: blank, status: 'completed', gross_total: 42 }));
    ok(await c.act('saveCard', { card_id: b.id, holes: [5, 5, 5, 5, 5, 5, 5, 5, 5, ...Array(9).fill(null)], status: 'completed' }));
    s = await c.snapshot(true);
    expect(teamScoreOf(s, 3, 1)).toBe(87);
    expect(await c.act('saveCard', { card_id: a.id, holes: blank, status: 'completed', gross_total: 200 })).toMatch(/between 9 and 180/);

    // Event 4 best ball: totals refused.
    ok(await c.act('lockEvent', { event_id: ids.eid(4) }));
    s = await c.snapshot(true);
    const bb = s.cards.find((x) => x.event_id === ids.eid(4))!;
    expect(await c.act('saveCard', { card_id: bb.id, holes: blank, status: 'completed', gross_total: 80 })).toMatch(/hole by hole/);
  });
});

describe('showdowns', () => {
  it('shows each team score live once its round is submitted, and the winner once both are in', async () => {
    const c = await connect(await freshDb(seedDemoFile()));
    // Demo: Event 2 showdowns are Team 1 vs Team 3 (both played) and Team 2 vs Team 4 (neither yet).
    let pub = await c.snapshot(false);
    expect(pub.showdowns.filter((d) => d.event_id === ids.eid(2))).toEqual([
      { event_id: ids.eid(2), team_x: ids.tid(1), team_y: ids.tid(3) },
      { event_id: ids.eid(2), team_x: ids.tid(2), team_y: ids.tid(4) },
    ]);
    expect(pub.cards.filter((x) => x.event_id === ids.eid(2))).toHaveLength(0); // scorecards stay private
    const e2 = pub.events[1];
    const [a, b] = pub.showdowns.filter((d) => d.event_id === e2.id).map((d) => showdownState(pub, e2, d));
    expect(a).toMatchObject({ status: 'decided', x: 79, y: 76, winner: ids.tid(3) });
    expect(b).toMatchObject({ status: 'waiting', x: null, y: null, winner: null });

    // Team 2 plays and is submitted: its score shows, Team 4's doesn't yet.
    const com = await c.snapshot(true);
    const card2 = com.cards.find((x) => x.event_id === e2.id && x.team_id === ids.tid(2))!;
    ok(await c.act('saveCard', { card_id: card2.id, holes: cardFor(com.events[1].par as number[], 81, 2), status: 'completed' }));
    pub = await c.snapshot(false);
    expect(pub.showdownScores.find((x) => x.team_id === ids.tid(2) && x.event_id === e2.id)).toBeUndefined(); // not submitted yet
    ok(await c.act('submitRound', { event_id: e2.id, team_id: ids.tid(2) }));
    pub = await c.snapshot(false);
    expect(showdownState(pub, e2, pub.showdowns.find((d) => d.team_x === ids.tid(2) && d.event_id === e2.id)!)).toMatchObject({ status: 'live', x: 81, y: null });
    // The database and the app engine agree on live scores.
    expect(pub.showdownScores.filter((x) => x.event_id === e2.id).sort((p, q) => p.team_id.localeCompare(q.team_id)))
      .toEqual(liveShowdownScores(await c.snapshot(true)).filter((x) => x.event_id === e2.id).sort((p, q) => p.team_id.localeCompare(q.team_id)));
  });

  it('a team is in one showdown per event; set by the commissioner until results are published', async () => {
    const c = await connect(await freshDb(seedDemoFile()));
    const pair = (x: number, y: number) => ({ team_x: ids.tid(x), team_y: ids.tid(y) });
    expect(await c.act('setShowdowns', { event_id: ids.eid(4), pairs: [pair(1, 2), pair(2, 3)] })).toMatch(/one showdown per event/);
    expect(await c.act('setShowdowns', { event_id: ids.eid(4), pairs: [pair(1, 1)] })).toMatch(/face itself/);
    expect(await c.act('setShowdowns', { event_id: ids.eid(4), pairs: [pair(1, 2)] }, 'public')).toMatch(/Only the commissioner/);
    ok(await c.act('setShowdowns', { event_id: ids.eid(4), pairs: [pair(4, 1), pair(3, 2)] }));
    expect((await c.snapshot(false)).showdowns.filter((d) => d.event_id === ids.eid(4))).toEqual([
      { event_id: ids.eid(4), ...pair(4, 1) }, { event_id: ids.eid(4), ...pair(3, 2) },
    ]);
    ok(await c.act('setShowdowns', { event_id: ids.eid(4), pairs: [] }));
    expect((await c.snapshot(false)).showdowns.filter((d) => d.event_id === ids.eid(4))).toEqual([]);
    expect(await c.act('setShowdowns', { event_id: ids.eid(1), pairs: [pair(1, 3)] })).toMatch(/Unpublish/);
    // Event 1 is official: Team 1 (66) beat Team 2 (69); Team 3 (64) beat Team 4 (69).
    const s = await c.snapshot(false);
    const states = s.showdowns.filter((d) => d.event_id === ids.eid(1)).map((d) => showdownState(s, s.events[0], d));
    expect(states.map((x) => [x.status, x.winner])).toEqual([['final', ids.tid(1)], ['final', ids.tid(3)]]);
    const rec = showdownRecords(s, s.events);
    expect(rec.get(ids.tid(3))).toEqual({ won: 2, lost: 0, halved: 0 });
    expect(rec.get(ids.tid(1))).toEqual({ won: 1, lost: 1, halved: 0 });
  });
});

describe('league setup', () => {
  let c: Client;
  beforeAll(async () => {
    c = await connect(await freshDb(leagueSetupFile()));
  }, 60_000);

  it('creates the 8 golfers, 4 permanent teams and the 5 fixed events', async () => {
    const s = await c.snapshot(false);
    const name = (id: string) => s.players.find((p) => p.id === id)!;
    expect(s.teams.map((t) => [t.team_number, name(t.player_a).name, name(t.player_a).handicap_index, name(t.player_b).name, name(t.player_b).handicap_index])).toEqual([
      [1, 'Donnie', 9, 'Viet', 18],
      [2, 'Austin', 11, 'Mike', 17.3],
      [3, 'Walter', 8.6, 'Rudy', 17],
      [4, 'Jim', 13.7, 'Travis', 16],
    ]);
    expect(s.events.map((e) => [e.format, e.holes])).toEqual([['scramble', 18], ['alt_shot', 18], ['stroke_aggregate', 9], ['best_ball', 18], ['scramble', 9]]);
    expect(s.events.map((e) => e.name)).toEqual([
      'Event 1 – 18-Hole 2-Person Scramble', 'Event 2 – 18-Hole Alternate Shot', 'Event 3 – 9-Hole Individual Stroke Play (Combined Team Score)',
      'Event 4 – 18-Hole 2-Person Best Ball', 'Event 5 – 9-Hole Scramble Championship',
    ]);
    expect(s.rounds).toHaveLength(20);
    expect(s.pairings).toHaveLength(0);
    expect(s.settings).toMatchObject({ season_year: 2026, entry_fee: 20 });
  });

  it('keeps teams one per golfer, and the league at 8', async () => {
    expect(await c.act('saveTeam', { id: ids.tid(1), name: 'Team 1', player_a: ids.pid(1), player_b: ids.pid(3) })).toMatch(/only one team/);
    await expect(c.sql(`insert into players (name) values ('Ninth')`)).rejects.toThrow(/8 golfers/);
  });

  it('keeps fees private but shows the pot count', async () => {
    ok(await c.act('setFee', { player_id: ids.pid(1), paid: true }));
    ok(await c.act('setFee', { player_id: ids.pid(2), paid: true }));
    const pub = await c.snapshot(false);
    expect(pub.fees).toEqual([]);
    expect(pub.paidCount).toBe(2);
    const com = await c.snapshot(true);
    expect(com.fees.filter((f) => f.paid)).toHaveLength(2);
    expect(await c.act('setFee', { player_id: ids.pid(3), paid: true }, 'public')).toMatch(/Only the commissioner/);
    expect((await c.snapshot(false)).paidCount).toBe(2);
  });

  it('saves settings, golfers, event setup and tee times', async () => {
    ok(await c.act('updateSettings', { league_name: 'JIMULATOR 2v2', entry_fee: 25, payout_note: '1st $100' }));
    ok(await c.act('savePlayer', { id: ids.pid(2), name: 'Viet N.', handicap_index: 17.5 }));
    ok(await c.act('updateEvent', { event_id: ids.eid(3), patch: { course_name: 'Pinehurst No. 2', tees: 'Blue', par: Array(18).fill(4), sim_settings: { green_speed: 'Fast', fairway_firmness: '', wind: 'Calm', putting: 'Auto-gimme 3ft', mulligans: 'None' } } }));
    ok(await c.act('scheduleRound', { event_id: ids.eid(3), team_id: ids.tid(2), date: '2026-12-20', time: '18:30' }));
    expect(await c.act('scheduleRound', { event_id: ids.eid(3), team_id: ids.tid(2), date: '2026-12-20', time: '25:00' })).toMatch(/start time/);
    expect(await c.act('updateEvent', { event_id: ids.eid(3), patch: { par: [9] } })).toMatch(/Par/);
    const s = await c.snapshot(false);
    expect(s.settings).toMatchObject({ league_name: 'JIMULATOR 2v2', entry_fee: 25, payout_note: '1st $100' });
    expect(s.players.find((p) => p.id === ids.pid(2))).toMatchObject({ name: 'Viet N.', handicap_index: 17.5 });
    expect(s.events[2]).toMatchObject({ course_name: 'Pinehurst No. 2', tees: 'Blue' });
    expect(s.events[2].sim_settings).toMatchObject({ green_speed: 'Fast', putting: 'Auto-gimme 3ft' });
    expect(s.rounds.find((r) => r.event_id === ids.eid(3) && r.team_id === ids.tid(2))).toMatchObject({ play_date: '2026-12-20', start_time: '18:30' });
  });
});

describe('demo seed', () => {
  let c: Client;
  beforeAll(async () => {
    c = await connect(await freshDb(seedDemoFile()));
  }, 60_000);

  it('publishes Event 1 with the tie ruled, matching the app engine', async () => {
    const s = await c.snapshot(false);
    const r = s.results.filter((x) => x.event_id === ids.eid(1)).sort((a, b) => a.position - b.position);
    expect(r.map((x) => [x.team_id, x.position, x.points, x.score, x.tied])).toEqual([
      [ids.tid(3), 1, 10, 64, false],
      [ids.tid(1), 2, 7, 66, false],
      [ids.tid(4), 3, 5, 69, true],
      [ids.tid(2), 4, 3, 69, true],
    ]);
    const app = (await buildDemoSnapshot()).results.filter((x) => x.event_id === ids.eid(1));
    for (const row of r) expect(app.find((x) => x.team_id === row.team_id)).toMatchObject({ position: row.position, points: row.points });
    expect(s.tieOrders.filter((t) => t.event_id === ids.eid(1))).toHaveLength(2);
  });

  it('keeps Event 2 scores private while teams are still to play', async () => {
    const pub = await c.snapshot(false);
    expect(pub.cards.filter((x) => x.event_id === ids.eid(2))).toHaveLength(0);
    expect(pub.cards.filter((x) => x.event_id === ids.eid(1))).toHaveLength(4);
    expect(pub.rounds.filter((x) => x.event_id === ids.eid(2) && x.status === 'submitted')).toHaveLength(2);
    const com = await c.snapshot(true);
    expect(com.cards.filter((x) => x.event_id === ids.eid(2) && x.status === 'completed')).toHaveLength(2);
  });

  it('only the commissioner can change anything', async () => {
    expect(await c.act('publishEvent', { event_id: ids.eid(2) }, 'public')).toMatch(/Only the commissioner/);
    expect(await c.act('updateEvent', { event_id: ids.eid(3), patch: { name: 'hacked' } }, 'public')).toMatch(/Only the commissioner/);
    expect((await c.snapshot(false)).events[2].name).toBe('Event 3 – 9-Hole Individual Stroke Play (Combined Team Score)');
    expect(await c.act('dropTables', {})).toMatch(/Unknown action/);
    expect(await c.act('publishEvent', { event_id: "x'; drop table cards; --" })).toMatch(/Invalid/);
  });

  it('refuses to publish until every team has submitted', async () => {
    expect(await c.act('publishEvent', { event_id: ids.eid(2) })).toMatch(/Waiting on Team 2, Team 4/);
  });

  it('locks the setup and freezes submitted rounds', async () => {
    const com = await c.snapshot(true);
    const card = (team: number) => com.cards.find((x) => x.event_id === ids.eid(2) && x.team_id === ids.tid(team))!;
    ok(await c.act('updateEvent', { event_id: ids.eid(2), patch: { tees: 'Black', course_name: 'TPC Sawgrass (Stadium)' } }));
    expect((await c.snapshot(false)).events[1]).toMatchObject({ tees: 'Black', course_name: 'TPC Sawgrass (Stadium)' });
    expect(await c.act('updateEvent', { event_id: ids.eid(2), patch: { format: 'scramble' } })).toMatch(/before the event is locked/);
    await expect(c.sql(`update events set event_number = 9 where id = $1`, [ids.eid(3)])).rejects.toThrow(/can't be changed/);
    expect(await c.act('saveCard', { card_id: card(3).id, holes: Array(18).fill(null), status: 'dna' })).toMatch(/submitted/);
    expect(await c.act('saveCard', { card_id: card(2).id, holes: [4, 4, 4, ...Array(15).fill(null)], status: 'completed' })).toMatch(/all 18 holes/);
    expect(await c.act('saveCard', { card_id: card(2).id, holes: Array(18).fill(99), status: 'completed' })).toMatch(/1–20/);
  });
});

// ---------------------------------------------------------------------------
// Every format, played through the server: the database matches the app engine,
// including ties and no-shows
// ---------------------------------------------------------------------------
describe('every event format: database matches the app engine', () => {
  let c: Client;
  beforeAll(async () => {
    c = await connect(await freshDb(leagueSetupFile()));
    await c.sql(`update events set course_name = 'Test Links', tees = 'White'`);
  }, 60_000);

  async function play(eventNo: number, scores: Record<string, { gross: number; seed: number } | 'dna' | 'dnf'>, tie?: number[]) {
    const ev = ids.eid(eventNo);
    ok(await c.act('lockEvent', { event_id: ev }));
    let s = await c.snapshot(true);
    const n = s.events.find((x) => x.id === ev)!.holes;
    const roundFor = (gross: number, seed: number) => [...cardFor(Array(n).fill(4), gross, seed), ...Array(18 - n).fill(null)];
    for (const card of s.cards.filter((x) => x.event_id === ev)) {
      const team = s.teams.find((t) => t.id === card.team_id)!;
      const key = card.player_id ? s.players.find((p) => p.id === card.player_id)!.name : `Team ${team.team_number}`;
      const sc = scores[key];
      if (sc == null) throw new Error(`no score for ${key}`);
      const [holes, status] =
        sc === 'dna' ? [Array(18).fill(null), 'dna'] : sc === 'dnf' ? [[...roundFor(n * 4 + 4, 1).slice(0, 5), ...Array(13).fill(null)], 'dnf'] : [roundFor(sc.gross, sc.seed), 'completed'];
      ok(await c.act('saveCard', { card_id: card.id, holes, status }));
    }
    for (let t = 1; t <= 4; t++) ok(await c.act('submitRound', { event_id: ev, team_id: ids.tid(t) }));
    s = await c.snapshot(true);
    const e = s.events.find((x) => x.id === ev)!;
    let out = eventOutcome(s, e);
    if (tie) {
      expect(out.blockers.join(' ')).toMatch(/tied/);
      expect(await c.act('publishEvent', { event_id: ev })).toMatch(/tie/i);
      ok(await c.act('setTieOrder', { event_id: ev, order: tie.map((t, i) => ({ team_id: ids.tid(t), tiebreak: i + 1 })) }));
      out = eventOutcome(await c.snapshot(true), e);
    }
    expect(out.blockers).toEqual([]);
    ok(await c.act('publishEvent', { event_id: ev }));
    const got = (await c.snapshot(false)).results.filter((r) => r.event_id === ev).sort((a, b) => a.position - b.position);
    expect(got.map((r) => ({ team_id: r.team_id, position: r.position, score: r.score, points: r.points, completed: r.completed, tied: r.tied }))).toEqual(
      out.results.map((r) => ({ team_id: r.team_id, position: r.position, score: r.score, points: r.points, completed: r.completed, tied: r.tied })),
    );
    return got;
  }

  it('Event 1 scramble: lowest team card wins', async () => {
    const got = await play(1, { 'Team 1': { gross: 66, seed: 1 }, 'Team 2': { gross: 70, seed: 2 }, 'Team 3': { gross: 64, seed: 3 }, 'Team 4': { gross: 72, seed: 4 } });
    expect(got.map((r) => [r.team_id, r.points])).toEqual([[ids.tid(3), 10], [ids.tid(1), 7], [ids.tid(2), 5], [ids.tid(4), 3]]);
  });

  it('Event 2 alternate shot: a tie waits for the commissioner, and a no-show team gets nothing', async () => {
    const got = await play(2, { 'Team 1': { gross: 75, seed: 1 }, 'Team 2': { gross: 75, seed: 5 }, 'Team 3': { gross: 73, seed: 3 }, 'Team 4': 'dna' }, [2, 1]);
    expect(got.map((r) => [r.team_id, r.position, r.points, r.tied])).toEqual([
      [ids.tid(3), 1, 10, false], [ids.tid(2), 2, 7, true], [ids.tid(1), 3, 5, true], [ids.tid(4), 4, 0, false],
    ]);
  });

  it("Event 3 stroke play over 9 holes: both golfers' scores added; a DNF leaves the team without a score", async () => {
    const got = await play(3, {
      Donnie: { gross: 40, seed: 1 }, Viet: { gross: 47, seed: 2 }, Austin: { gross: 41, seed: 3 }, Mike: { gross: 44, seed: 4 },
      Walter: { gross: 39, seed: 5 }, Rudy: 'dnf', Jim: { gross: 42, seed: 7 }, Travis: { gross: 44, seed: 8 },
    });
    // Team 2: 41 + 44 = 85 · Team 4: 42 + 44 = 86 · Team 1: 40 + 47 = 87 · Team 3: Rudy didn't finish → no score
    expect(got.map((r) => [r.team_id, r.score, r.points])).toEqual([[ids.tid(2), 85, 10], [ids.tid(4), 86, 7], [ids.tid(1), 87, 5], [ids.tid(3), null, 0]]);
  });

  it('Event 4 best ball: the lower gross on each hole', async () => {
    await play(4, {
      Donnie: { gross: 80, seed: 1 }, Viet: { gross: 90, seed: 2 }, Austin: { gross: 82, seed: 3 }, Mike: { gross: 85, seed: 4 },
      Walter: { gross: 78, seed: 5 }, Rudy: 'dna', Jim: { gross: 83, seed: 7 }, Travis: { gross: 84, seed: 8 },
    }, [2, 1]);
  });

  it('Event 5 Scramble Championship: lowest 9-hole team card wins', async () => {
    const got = await play(5, { 'Team 1': { gross: 33, seed: 1 }, 'Team 2': { gross: 31, seed: 2 }, 'Team 3': { gross: 34, seed: 3 }, 'Team 4': { gross: 32, seed: 4 } });
    expect(got.map((r) => [r.team_id, r.score, r.points])).toEqual([[ids.tid(2), 31, 10], [ids.tid(4), 32, 7], [ids.tid(1), 33, 5], [ids.tid(3), 34, 3]]);
  });
});

describe('match play, if the commissioner picks it', () => {
  it('12 matches from separate 9-hole rounds, with a swapped pairing and a no-show; database matches the app engine', async () => {
    const c = await connect(await freshDb(leagueSetupFile()));
    const ev = ids.eid(5);
    ok(await c.act('updateEvent', { event_id: ev, patch: { format: 'match_play', course_name: 'Test Links', tees: 'White' } }));
    ok(await c.act('setPairing', { event_id: ev, team_x: ids.tid(4), team_y: ids.tid(1), swap: true }));
    ok(await c.act('lockEvent', { event_id: ev }));
    let s = await c.snapshot(true);
    expect(s.events[4]).toMatchObject({ format: 'match_play', holes: 9, name: 'Event 5 – 9-Hole Individual Match Play Championship' });
    const gross: Record<string, number | 'dna'> = { Donnie: 38, Viet: 44, Austin: 40, Mike: 43, Walter: 37, Rudy: 45, Jim: 'dna', Travis: 42 };
    for (const card of s.cards.filter((x) => x.event_id === ev)) {
      const g = gross[s.players.find((p) => p.id === card.player_id)!.name];
      ok(await c.act('saveCard', g === 'dna'
        ? { card_id: card.id, holes: Array(18).fill(null), status: 'dna' }
        : { card_id: card.id, holes: [...cardFor(Array(9).fill(4), g, card.player_id!.charCodeAt(35)), ...Array(9).fill(null)], status: 'completed' }));
    }
    for (let t = 1; t <= 4; t++) ok(await c.act('submitRound', { event_id: ev, team_id: ids.tid(t) }));
    s = await c.snapshot(true);
    const e = s.events[4];
    let out = eventOutcome(s, e);
    const open = out.ties.find((t) => !t.ruled);
    if (open) {
      ok(await c.act('setTieOrder', { event_id: ev, order: open.team_ids.map((team_id, i) => ({ team_id, tiebreak: i + 1 })) }));
      out = eventOutcome(await c.snapshot(true), e);
    }
    expect(out.blockers).toEqual([]);
    ok(await c.act('publishEvent', { event_id: ev }));
    const got = (await c.snapshot(false)).results.filter((r) => r.event_id === ev).sort((a, b) => a.position - b.position);
    expect(got.map((r) => [r.team_id, r.position, r.score, r.points])).toEqual(out.results.map((r) => [r.team_id, r.position, r.score, r.points]));
    expect(got.reduce((t, r) => t + (r.score as number), 0)).toBe(12);
  });
});
