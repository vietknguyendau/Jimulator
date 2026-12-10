// Commissioner workflows through the same data layer the app uses.
import { beforeEach, describe, expect, it } from 'vitest';
import { buildDemoSnapshot, cardFor, ids, leagueSnapshot } from '../src/data/demoSeed';
import { DEMO_COMMISSIONER, LocalRepo, memoryKV, type KV } from '../src/data/localRepo';
import { eventPhase } from '../src/lib/eventPhase';
import { seasonStandings, teamScore } from '../src/lib/league';
import type { Snapshot } from '../src/lib/types';

const par = Array(18).fill(4);
let kv: KV;
let repo: LocalRepo;
let demo: Snapshot;

async function fresh(seed: () => Snapshot) {
  kv = memoryKV();
  repo = new LocalRepo(kv, seed);
  await repo.signIn(DEMO_COMMISSIONER.email, DEMO_COMMISSIONER.password);
}
async function setCourse(n: number) {
  await repo.updateEvent(ids.eid(n), { course_name: 'Test Links', tees: 'White' });
}
async function cardsOf(n: number, team: number) {
  return (await repo.load()).cards.filter((c) => c.event_id === ids.eid(n) && c.team_id === ids.tid(team));
}
async function playTeam(n: number, team: number, gross: number) {
  for (const c of await cardsOf(n, team)) await repo.saveCard(c.id, cardFor(par, gross, team), 'completed');
  await repo.submitRound(ids.eid(n), ids.tid(team));
}

beforeEach(async () => {
  demo ??= await buildDemoSnapshot();
  await fresh(() => JSON.parse(JSON.stringify(leagueSnapshot())));
});

describe('locking creates the right scorecards', () => {
  it('one team card for scramble and alternate shot; one per golfer otherwise', async () => {
    for (const n of [1, 2, 3, 4, 5]) {
      await setCourse(n);
      await repo.lockEvent(ids.eid(n));
    }
    const s = await repo.load();
    const count = (n: number) => s.cards.filter((c) => c.event_id === ids.eid(n)).length;
    expect([1, 2, 3, 4, 5].map(count)).toEqual([4, 4, 8, 8, 4]); // Event 5 is the 9-hole scramble
  });

  it('needs a course and tees; course details stay editable, format and holes fixed once locked', async () => {
    await expect(repo.lockEvent(ids.eid(1))).rejects.toThrow(/course and tees/);
    await setCourse(1);
    await repo.lockEvent(ids.eid(1));
    await repo.updateEvent(ids.eid(1), { tees: 'Black', name: 'Event 1 – Opening Scramble' });
    expect((await repo.load()).events[0]).toMatchObject({ tees: 'Black', name: 'Event 1 – Opening Scramble' });
    await expect(repo.updateEvent(ids.eid(1), { format: 'best_ball' })).rejects.toThrow(/before the event is locked/);
    await expect(repo.updateEvent(ids.eid(1), { holes: 9 })).rejects.toThrow(/before the event is locked/);
    const [c] = await cardsOf(1, 1);
    await repo.saveCard(c.id, [4, ...Array(17).fill(null)], 'pending');
    await expect(repo.unlockEvent(ids.eid(1))).rejects.toThrow(/stays locked/);
  });
});

describe('a season event, start to finish', () => {
  it('keeps scores private while teams play on different days, then publishes 10/7/5/3', async () => {
    await setCourse(1);
    await repo.scheduleRound(ids.eid(1), ids.tid(3), '2026-12-01', '18:30');
    await repo.lockEvent(ids.eid(1));
    await playTeam(1, 3, 66);
    await playTeam(1, 1, 68);
    await repo.signOut();
    const pub = await repo.load();
    expect(eventPhase(pub.events[0], pub.rounds).label).toBe('2 of 4 teams played');
    expect(pub.cards.filter((c) => c.event_id === ids.eid(1))).toHaveLength(0);
    await repo.signIn(DEMO_COMMISSIONER.email, DEMO_COMMISSIONER.password);
    await expect(repo.publishEvent(ids.eid(1))).rejects.toThrow(/Waiting on Team 2, Team 4/);
    await playTeam(1, 2, 70);
    await playTeam(1, 4, 72);
    await repo.publishEvent(ids.eid(1));
    await repo.signOut();
    const after = await repo.load();
    expect(after.cards.filter((c) => c.event_id === ids.eid(1))).toHaveLength(4);
    const res = after.results.filter((r) => r.event_id === ids.eid(1)).sort((a, b) => a.position - b.position);
    expect(res.map((r) => [r.team_id, r.points])).toEqual([[ids.tid(3), 10], [ids.tid(1), 7], [ids.tid(2), 5], [ids.tid(4), 3]]);
    expect(seasonStandings(after.teams, after.events, after.results)[0]).toMatchObject({ points: 10, wins: 1 });
  });

  it('freezes a submitted round until it is reopened', async () => {
    await setCourse(1);
    await repo.lockEvent(ids.eid(1));
    await playTeam(1, 1, 68);
    const [c] = await cardsOf(1, 1);
    await expect(repo.saveCard(c.id, cardFor(par, 67, 1), 'completed')).rejects.toThrow(/submitted/);
    await repo.reopenRound(ids.eid(1), ids.tid(1));
    await repo.saveCard(c.id, cardFor(par, 67, 1), 'completed');
  });

  it('won\'t submit a team with an unfinished scorecard', async () => {
    await setCourse(3);
    await repo.lockEvent(ids.eid(3));
    const [a] = await cardsOf(3, 1);
    await repo.saveCard(a.id, [...cardFor(par.slice(0, 9), 40, 1), ...Array(9).fill(null)], 'completed'); // Event 3 is 9 holes
    await expect(repo.submitRound(ids.eid(3), ids.tid(1))).rejects.toThrow(/Mark every scorecard/);
  });

  it('holds a tie for the commissioner, then publishes the ruling', async () => {
    await setCourse(2);
    await repo.lockEvent(ids.eid(2));
    await playTeam(2, 1, 74);
    await playTeam(2, 2, 74);
    await playTeam(2, 3, 72);
    await playTeam(2, 4, 76);
    await expect(repo.publishEvent(ids.eid(2))).rejects.toThrow(/Team 1 and Team 2 are tied for 2nd–3rd/);
    await repo.setTieOrder(ids.eid(2), [{ team_id: ids.tid(2), tiebreak: 1 }, { team_id: ids.tid(1), tiebreak: 2 }]);
    await repo.publishEvent(ids.eid(2));
    const res = (await repo.load()).results.filter((r) => r.event_id === ids.eid(2)).sort((a, b) => a.position - b.position);
    expect(res.map((r) => [r.team_id, r.points, r.tied])).toEqual([[ids.tid(3), 10, false], [ids.tid(2), 7, true], [ids.tid(1), 5, true], [ids.tid(4), 3, false]]);
  });
});

describe('teams, pairings and fees', () => {
  it('keeps a golfer on one team, and teams together once play starts', async () => {
    await expect(repo.saveTeam({ id: ids.tid(1), name: 'Team 1', player_a: ids.pid(1), player_b: ids.pid(3) })).rejects.toThrow(/only one team/);
    await repo.saveTeam({ id: ids.tid(1), name: 'Donnie & Viet', player_a: ids.pid(1), player_b: ids.pid(2) });
    await setCourse(1);
    await repo.lockEvent(ids.eid(1));
    await expect(repo.saveTeam({ id: ids.tid(1), name: 'x', player_a: ids.pid(2), player_b: ids.pid(1) })).rejects.toThrow(/stay together/);
  });

  it('lets the commissioner change match play pairings only before locking', async () => {
    await repo.updateEvent(ids.eid(5), { format: 'match_play', holes: 18 });
    expect((await repo.load()).events[4].name).toBe('Event 5 – 18-Hole Individual Match Play Championship');
    await repo.setPairing(ids.eid(5), ids.tid(1), ids.tid(2), true);
    expect((await repo.load()).pairings.find((p) => p.team_x === ids.tid(1) && p.team_y === ids.tid(2))!.swap).toBe(true);
    await setCourse(5);
    await repo.lockEvent(ids.eid(5));
    await expect(repo.setPairing(ids.eid(5), ids.tid(1), ids.tid(2), false)).rejects.toThrow(/Unlock/);
  });

  it('tracks who paid privately and shows the pot publicly', async () => {
    await repo.setFee(ids.pid(1), true);
    await repo.setFee(ids.pid(2), true);
    expect((await repo.load()).fees.filter((f) => f.paid)).toHaveLength(2);
    await repo.signOut();
    const pub = await repo.load();
    expect(pub.fees).toEqual([]);
    expect(pub.paidCount).toBe(2);
  });
});

describe('9-hole events', () => {
  it('Event 3 is 9 holes per golfer: holes 10–18 stay empty and both 9-hole scores are added', async () => {
    await setCourse(3);
    await repo.lockEvent(ids.eid(3));
    const [a, b] = await cardsOf(3, 1);
    const nine = [5, 4, 4, 5, 4, 3, 5, 4, 4]; // 38
    await expect(repo.saveCard(a.id, [...nine, 4, ...Array(8).fill(null)], 'completed')).rejects.toThrow(/9 holes/);
    await expect(repo.saveCard(a.id, [...nine.slice(0, 8), ...Array(10).fill(null)], 'completed')).rejects.toThrow(/all 9 holes/);
    await repo.saveCard(a.id, [...nine, ...Array(9).fill(null)], 'completed');
    await repo.saveCard(b.id, [...nine.map((x) => x + 1), ...Array(9).fill(null)], 'completed'); // 47
    const s = await repo.load();
    const e = s.events[2];
    expect(e.holes).toBe(9);
    expect(teamScore(s, e, s.teams[0]).score).toBe(85);
  });
});

describe('demo season', () => {
  it('has Event 1 official with a ruled tie and Event 2 half played', async () => {
    const r = demo.results.filter((x) => x.event_id === ids.eid(1)).sort((a, b) => a.position - b.position);
    expect(r.map((x) => [x.team_id, x.position, x.points, x.tied])).toEqual([
      [ids.tid(3), 1, 10, false], [ids.tid(1), 2, 7, false], [ids.tid(4), 3, 5, true], [ids.tid(2), 4, 3, true],
    ]);
    expect(demo.rounds.filter((x) => x.event_id === ids.eid(2) && x.status === 'submitted')).toHaveLength(2);
    expect(demo.paidCount).toBe(5);
  });
});
