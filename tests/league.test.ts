// The 2v2 rules, checked against hand-worked examples.
import { describe, expect, it } from 'vitest';
import { eventOutcome, matchList, playMatch, seasonStandings, teamScore, potSummary } from '../src/lib/league';
import type { Card, EventFormat, EventResult, LeagueEvent, Team, TeamRound } from '../src/lib/types';

const teams: Team[] = [
  { id: 't1', team_number: 1, name: 'Team 1', player_a: 'donnie', player_b: 'viet' },
  { id: 't2', team_number: 2, name: 'Team 2', player_a: 'austin', player_b: 'mike' },
  { id: 't3', team_number: 3, name: 'Team 3', player_a: 'walter', player_b: 'rudy' },
  { id: 't4', team_number: 4, name: 'Team 4', player_a: 'jim', player_b: 'travis' },
];
const ev = (format: EventFormat, n = 1, holesN: 9 | 18 = 18): LeagueEvent => ({
  id: `e${n}`, season_year: 2026, event_number: n, format, holes: holesN, name: '', course_name: 'x', tees: 'x', par: null,
  sim_settings: { green_speed: '', fairway_firmness: '', wind: '', putting: '', mulligans: '' }, status: 'locked', locked_at: null, published_at: null,
});
const holes = (gross: number) => Array.from({ length: 18 }, (_, i) => Math.floor(gross / 18) + (i < gross % 18 ? 1 : 0));
const card = (e: string, team: string, player: string | null, h: (number | null)[], status: Card['status'] = 'completed'): Card => ({
  id: `${e}-${team}-${player}`, event_id: e, team_id: team, player_id: player, hole_scores: h, status, updated_at: '',
});
const submitted = (e: string): TeamRound[] => teams.map((t) => ({ event_id: e, team_id: t.id, play_date: '2026-12-01', start_time: '18:00', status: 'submitted', submitted_at: '' }));
const snap = (cards: Card[], extra: Partial<{ tieOrders: { event_id: string; team_id: string; tiebreak: number }[]; rounds: TeamRound[] }> = {}) => ({
  teams, pairings: [], cards, tieOrders: extra.tieOrders ?? [], rounds: extra.rounds ?? submitted('e1'),
});

describe('team scores (gross, 18 holes, no handicaps)', () => {
  it('scramble and alternate shot: the team card total', () => {
    const e = ev('scramble');
    const s = snap([card('e1', 't1', null, holes(68))]);
    expect(teamScore(s, e, teams[0]).score).toBe(68);
  });
  it('individual stroke play: both golfers added together, and both must finish', () => {
    const e = ev('stroke_aggregate');
    const s = snap([card('e1', 't1', 'donnie', holes(80)), card('e1', 't1', 'viet', holes(92))]);
    expect(teamScore(s, e, teams[0]).score).toBe(172);
    const s2 = snap([card('e1', 't1', 'donnie', holes(80)), card('e1', 't1', 'viet', [...holes(92).slice(0, 10), ...Array(8).fill(null)], 'dnf')]);
    expect(teamScore(s2, e, teams[0]).score).toBeNull();
  });
  it('best ball: the lower gross on each hole', () => {
    const e = ev('best_ball');
    const a = [4, 5, 3, 4, 5, 4, 3, 5, 4, 4, 5, 3, 4, 5, 4, 3, 5, 4]; // 74
    const b = [5, 4, 4, 3, 6, 4, 4, 4, 5, 3, 5, 4, 5, 4, 4, 3, 4, 5]; // 76
    const best = a.reduce((t, x, i) => t + Math.min(x, b[i]), 0);
    const s = snap([card('e1', 't1', 'donnie', a), card('e1', 't1', 'viet', b)]);
    expect(best).toBe(68); // 4+4+3+3+5+4+3+4+4+3+5+3+4+4+4+3+4+4
    expect(teamScore(s, e, teams[0]).score).toBe(68);
    // If one partner doesn't play, the other's ball still counts.
    const s2 = snap([card('e1', 't1', 'donnie', a), card('e1', 't1', 'viet', Array(18).fill(null), 'dna')]);
    expect(teamScore(s2, e, teams[0]).score).toBe(74);
  });
});

describe('Event 5 match play', () => {
  it('pairs each golfer with one golfer from each other team: 12 matches, 3 per golfer', () => {
    const list = matchList(teams, [], 'e5');
    expect(list).toHaveLength(12);
    for (const p of ['donnie', 'viet', 'austin', 'mike', 'walter', 'rudy', 'jim', 'travis']) {
      expect(list.filter((m) => m.a === p || m.b === p)).toHaveLength(3);
    }
    // Default: A vs A and B vs B. Swapped: A vs B.
    expect(list[0]).toMatchObject({ a: 'donnie', b: 'austin' });
    const swapped = matchList(teams, [{ event_id: 'e5', team_x: 't1', team_y: 't2', swap: true }], 'e5');
    expect(swapped[0]).toMatchObject({ a: 'donnie', b: 'mike' });
    expect(swapped[1]).toMatchObject({ a: 'viet', b: 'austin' });
  });
  it('scores hole by hole from separate rounds: win 1, tie 0.5, loss 0, no-show loses', () => {
    const a = card('e5', 't1', 'donnie', [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4]);
    const b = card('e5', 't2', 'austin', [3, 5, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 5, 5]);
    expect(playMatch(a, b)).toMatchObject({ margin: 2, aWins: true, points_a: 1, points_b: 0 }); // won 3 holes, lost 1
    const c = card('e5', 't2', 'austin', [3, 5, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4]);
    expect(playMatch(a, c)).toMatchObject({ margin: 0, aWins: null, points_a: 0.5, points_b: 0.5 });
    const gone = card('e5', 't2', 'austin', Array(18).fill(null), 'dna');
    expect(playMatch(a, gone)).toMatchObject({ result: 'forfeit', points_a: 1, points_b: 0 });
  });
  it("combines each team's match points, max 6", () => {
    const e = ev('match_play', 5);
    // Team 1 shoots 70 each; everyone else 80 → Team 1 wins all 6 matches.
    const cards = teams.flatMap((t) => [t.player_a, t.player_b].map((p) => card('e5', t.id, p, holes(t.id === 't1' ? 70 : 80))));
    const s = { ...snap(cards, { rounds: submitted('e5') }) };
    expect(teamScore(s, e, teams[0]).score).toBe(6);
    expect(teamScore(s, e, teams[1]).score).toBe(2); // loses 2 to Team 1, halves 4 → 2
    const out = eventOutcome(s, { ...e, id: 'e5' });
    expect(out.results[0]).toMatchObject({ team_id: 't1', position: 1, points: 10 });
    // Teams 2–4 are level on 2 points each → the commissioner must order them.
    expect(out.ties).toEqual([{ team_ids: ['t2', 't3', 't4'], places: [2, 3, 4], ruled: false }]);
    expect(out.blockers.join(' ')).toMatch(/tied for 2nd–3rd–4th/);
  });
});

describe('event finishing order and points', () => {
  const scrambleCards = (g: Record<string, number>) => Object.entries(g).map(([t, n]) => card('e1', t, null, holes(n)));

  it('awards 10, 7, 5, 3 by finishing position (lowest score wins)', () => {
    const out = eventOutcome(snap(scrambleCards({ t1: 66, t2: 70, t3: 64, t4: 72 })), ev('scramble'));
    expect(out.results.map((r) => [r.team_id, r.position, r.points])).toEqual([['t3', 1, 10], ['t1', 2, 7], ['t2', 3, 5], ['t4', 4, 3]]);
    expect(out.blockers).toEqual([]);
  });

  it("holds a tie until the commissioner rules, then follows the ruling", () => {
    const cards = scrambleCards({ t1: 66, t2: 66, t3: 64, t4: 72 });
    const open = eventOutcome(snap(cards), ev('scramble'));
    expect(open.blockers).toEqual(['Team 1 and Team 2 are tied for 2nd–3rd. Set the tiebreak order.']);
    const ruled = eventOutcome(snap(cards, { tieOrders: [{ event_id: 'e1', team_id: 't2', tiebreak: 1 }, { event_id: 'e1', team_id: 't1', tiebreak: 2 }] }), ev('scramble'));
    expect(ruled.blockers).toEqual([]);
    expect(ruled.results.map((r) => [r.team_id, r.position, r.points, r.tied])).toEqual([
      ['t3', 1, 10, false], ['t2', 2, 7, true], ['t1', 3, 5, true], ['t4', 4, 3, false],
    ]);
  });

  it('puts a team without a complete score last, with no points', () => {
    const cards = [...scrambleCards({ t1: 66, t2: 70, t3: 64 }), card('e1', 't4', null, Array(18).fill(null), 'dna')];
    const out = eventOutcome(snap(cards), ev('scramble'));
    expect(out.results[3]).toMatchObject({ team_id: 't4', position: 4, points: 0, completed: false });
  });

  it('waits for every team to submit', () => {
    const rounds = submitted('e1').map((r, i) => (i === 3 ? { ...r, status: 'scheduled' as const } : r));
    const out = eventOutcome(snap(scrambleCards({ t1: 66, t2: 70, t3: 64, t4: 72 }), { rounds }), ev('scramble'));
    expect(out.blockers[0]).toBe('Waiting on Team 4 to finish and submit.');
  });
});

describe('season standings', () => {
  const pub = (n: number): LeagueEvent => ({ ...ev('scramble', n), status: 'published' });
  const res = (e: number, t: string, position: number): EventResult => ({
    event_id: `e${e}`, team_id: t, position, score: 0, points: [10, 7, 5, 3][position - 1], completed: true, tied: false,
  });

  it('adds team points; max 50', () => {
    const events = [1, 2, 3, 4, 5].map(pub);
    const results = [1, 2, 3, 4, 5].flatMap((e) => [res(e, 't1', 1), res(e, 't2', 2), res(e, 't3', 3), res(e, 't4', 4)]);
    const s = seasonStandings(teams, events, results);
    expect(s.map((r) => [r.team.id, r.points])).toEqual([['t1', 50], ['t2', 35], ['t3', 25], ['t4', 15]]);
  });

  it('breaks a points tie by event wins, then combined positions, then Event 5', () => {
    const events = [1, 2, 3, 4, 5].map(pub);
    const a = [res(1, 't1', 1), res(2, 't1', 4), res(3, 't1', 4), res(4, 't1', 1), res(5, 't1', 4)]; // 29, 2 wins
    const b = [res(1, 't2', 2), res(2, 't2', 1), res(3, 't2', 2), res(4, 't2', 3), res(5, 't2', 4)]; // 7+10+7+5+3 = 32
    const c = [res(1, 't3', 3), res(2, 't3', 2), res(3, 't3', 1), res(4, 't3', 4), res(5, 't3', 3)]; // 5+7+10+3+5 = 30
    const d = [res(1, 't4', 4), res(2, 't4', 3), res(3, 't4', 3), res(4, 't4', 2), res(5, 't4', 1)]; // 3+5+5+7+10 = 30
    const s = seasonStandings(teams, events, [...a, ...b, ...c, ...d]);
    expect(s[0].team.id).toBe('t2');
    // t3 and t4: 30 points, 1 win each, positions 13 vs 13 → Event 5: t4 1st beats t3 3rd.
    expect(s.map((r) => r.team.id)).toEqual(['t2', 't4', 't3', 't1']);
    expect(s[2].decidedBy).toBe('best Event 5 result');
  });
});

describe('entry fees', () => {
  it('$20 per golfer, $160 expected', () => {
    expect(potSummary(20, 8, 5)).toEqual({ expected: 160, collected: 100, paid: 5, golfers: 8 });
  });
});

describe('9-hole events', () => {
  const nine = (gross: number) => [...Array.from({ length: 9 }, (_, i) => Math.floor(gross / 9) + (i < gross % 9 ? 1 : 0)), ...Array(9).fill(null)];
  it('9-hole scramble: the team card over 9 holes', () => {
    const e = ev('scramble', 1, 9);
    expect(teamScore(snap([card('e1', 't1', null, nine(33))]), e, teams[0]).score).toBe(33);
    // An 18-hole card doesn't count as a finished 9-hole round.
    expect(teamScore(snap([card('e1', 't1', null, holes(68))]), e, teams[0]).score).toBeNull();
  });
  it("9-hole stroke play: both golfers' 9-hole scores added (42 + 45 = 87)", () => {
    const e = ev('stroke_aggregate', 1, 9);
    const s = snap([card('e1', 't1', 'donnie', nine(42)), card('e1', 't1', 'viet', nine(45))]);
    expect(teamScore(s, e, teams[0]).score).toBe(87);
  });
  it('9-hole best ball: the lower score on each of 9 holes', () => {
    const e = ev('best_ball', 1, 9);
    const a = [4, 5, 4, 3, 5, 4, 4, 5, 4, ...Array(9).fill(null)];
    const b = [5, 4, 4, 4, 4, 5, 3, 5, 5, ...Array(9).fill(null)];
    const s = snap([card('e1', 't1', 'donnie', a), card('e1', 't1', 'viet', b)]);
    expect(teamScore(s, e, teams[0]).score).toBe(4 + 4 + 4 + 3 + 4 + 4 + 3 + 5 + 4);
  });
});
