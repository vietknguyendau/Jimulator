// Writes db/neon_setup.sql (database + the real league, ready to play) and db/neon_setup_demo.sql
// (database + the league + demo play) from db/migrations and src/data/demoSeed.ts.
// Each is a single file to paste into Neon's SQL Editor.   Run: npx tsx scripts/generate-sql.ts
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cardFor, DEMO_EVENTS, DEMO_PAID, eventName, ids, LEAGUE_PLAYERS, LEAGUE_TEAMS, SEASON } from '../src/data/demoSeed';
import { OFFICIAL_EVENTS } from '../src/lib/league';

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const arr = (h: (number | null)[]) => `array[${h.map((x) => (x == null ? 'null' : x)).join(',')}]::smallint[]`;

export function leagueSql(): string {
  const out: string[] = [];
  out.push(`insert into public.league_settings (id, league_name, season_year, entry_fee)
values (1, 'JIMULATOR 2v2 Sim Golf League', ${SEASON}, 20) on conflict (id) do nothing;
`);
  out.push('-- The 8 golfers. Handicaps were used only to build balanced teams; all scoring is gross.');
  out.push('insert into public.players (id, name, handicap_index) values');
  out.push(LEAGUE_PLAYERS.map((p) => `  (${q(ids.pid(p.n))}, ${q(p.name)}, ${p.index})`).join(',\n') + '\non conflict (id) do nothing;\n');
  out.push('-- The 4 permanent teams.');
  out.push('insert into public.teams (id, team_number, name, player_a, player_b) values');
  out.push(LEAGUE_TEAMS.map((t) => `  (${q(ids.tid(t.n))}, ${t.n}, ${q(t.name)}, ${q(ids.pid(t.a))}, ${q(ids.pid(t.b))})`).join(',\n') + '\non conflict (id) do nothing;\n');
  out.push('-- The official five events (the commissioner can edit each one before it is locked).');
  out.push('insert into public.events (id, season_year, event_number, format, holes, name) values');
  out.push(OFFICIAL_EVENTS.map((e, i) => `  (${q(ids.eid(i + 1))}, ${SEASON}, ${i + 1}, ${q(e.format)}, ${e.holes}, ${q(eventName(i + 1))})`).join(',\n') + '\non conflict (id) do nothing;\n');
  out.push('-- Every team gets a round to schedule for every event.');
  out.push(`insert into public.team_rounds (event_id, team_id)
select e.id, t.id from public.events e cross join public.teams t where e.season_year = ${SEASON}
on conflict do nothing;
`);
  out.push(`insert into public.fees (player_id) select id from public.players on conflict do nothing;\n`);
  return out.join('\n');
}

function demoSql(): string {
  const out: string[] = [leagueSql(), '-- ---- Demo play ----'];
  out.push(`update public.fees set paid = true, paid_at = now() where player_id in (${DEMO_PAID.map((p) => q(ids.pid(p))).join(', ')});\n`);
  for (const d of DEMO_EVENTS) {
    const e = q(ids.eid(d.n));
    if (d.course) {
      out.push(`update public.events set course_name = ${q(d.course.name)}, tees = ${q(d.course.tees)}, par = ${arr(d.course.par)}, sim_settings = ${q(JSON.stringify(d.course.sim))}::jsonb where id = ${e};`);
    }
    for (const r of d.rounds) {
      out.push(`update public.team_rounds set play_date = ${q(r.date)}, start_time = ${q(r.time)} where event_id = ${e} and team_id = ${q(ids.tid(r.team))};`);
    }
    if (d.showdowns) {
      out.push(`select app_private.set_showdowns(${e}, ${q(JSON.stringify(d.showdowns.map(([x, y]) => ({ team_x: ids.tid(x), team_y: ids.tid(y) }))))}::jsonb);`);
    }
    if (d.lock) out.push(`select app_private.lock_event_core(${e});\nselect set_config('jimulator.workflow', 'off', true);`);
    for (const [team, gross] of Object.entries(d.teamGross ?? {})) {
      out.push(`update public.cards set hole_scores = ${arr(cardFor(d.course!.par, gross, Number(team) * 3))}, status = 'completed' where event_id = ${e} and team_id = ${q(ids.tid(Number(team)))} and player_id is null;`);
    }
    for (const [p, gross] of Object.entries(d.playerGross ?? {})) {
      out.push(`update public.cards set hole_scores = ${arr(cardFor(d.course!.par, gross, Number(p) * 5))}, status = ${q(d.status?.[Number(p)] ?? 'completed')} where event_id = ${e} and player_id = ${q(ids.pid(Number(p)))};`);
    }
    for (const t of d.submit ?? []) out.push(`select app_private.submit_round_core(${e}, ${q(ids.tid(t))});\nselect set_config('jimulator.workflow', 'off', true);`);
    for (const o of d.tieOrder ?? []) out.push(`insert into public.tie_orders (event_id, team_id, tiebreak) values (${e}, ${q(ids.tid(o.team))}, ${o.tiebreak});`);
    if (d.publish) out.push(`select app_private.publish_event_core(${e});\nselect set_config('jimulator.workflow', 'off', true);`);
    out.push('');
  }
  return out.join('\n');
}

const migrations = () => {
  const dir = new URL('../db/migrations/', import.meta.url);
  return readdirSync(dir).sort().map((f) => `-- ==== db/migrations/${f} ====\n` + readFileSync(new URL(f, dir), 'utf8')).join('\n');
};

/** League data only (used by the tests on top of the migrations). */
export const leagueSetupFile = () => `begin;\n${leagueSql()}\ncommit;\n`;
export const seedDemoFile = () => `begin;\n${demoSql()}\ncommit;\n`;

export const neonSetupFile = () =>
  `-- JIMULATOR 2v2 Sim Golf League — complete Neon setup. Generated by scripts/generate-sql.ts.
-- Paste this whole file into the Neon SQL Editor and run it once on an empty database.
-- It creates the tables and rules, then the 8 golfers, 4 teams and 5 events.
-- Then add the commissioner login (see README).

${migrations()}
-- ==== The league ====
${leagueSetupFile()}`;

export const neonSetupDemoFile = () =>
  `-- JIMULATOR 2v2 — complete Neon setup WITH DEMO PLAY, for trying the app only. Generated by scripts/generate-sql.ts.
-- Event 1 is official (Teams 2 and 4 tied for 3rd; the commissioner ruled Team 4 ahead).
-- Event 2 is in progress: Teams 3 and 1 have played, Teams 2 and 4 are still to play.

${migrations()}
-- ==== The league + demo play ====
${seedDemoFile()}`;

/**
 * Migrations from 004 on, embedded in the server so a live database upgrades itself on the next
 * request after a deploy (001–003 are the original setup, run by hand from db/neon_setup.sql).
 */
export const upgradesFile = () => {
  const dir = new URL('../db/migrations/', import.meta.url);
  const list = readdirSync(dir)
    .sort()
    .map((f) => ({ f, version: Number(f.slice(0, 3)) }))
    .filter((m) => m.version >= 4)
    .map((m) => {
      const sql = readFileSync(new URL(m.f, dir), 'utf8');
      if (sql.includes('$upgrade$')) throw new Error(`${m.f} must not contain $upgrade$`);
      return `  { version: ${m.version}, name: ${JSON.stringify(m.f)}, sql: ${JSON.stringify(sql)} },`;
    });
  return `// Generated by scripts/generate-sql.ts from db/migrations (004 and later). Do not edit.\nexport const UPGRADES: { version: number; name: string; sql: string }[] = [\n${list.join('\n')}\n];\n`;
};

if (process.argv[1]?.endsWith('generate-sql.ts')) {
  writeFileSync(new URL('../api/_lib/upgrades.ts', import.meta.url), upgradesFile());
  writeFileSync(new URL('../db/neon_setup.sql', import.meta.url), neonSetupFile());
  writeFileSync(new URL('../db/neon_setup_demo.sql', import.meta.url), neonSetupDemoFile());
  console.log('wrote api/_lib/upgrades.ts, db/neon_setup.sql and db/neon_setup_demo.sql');
}
