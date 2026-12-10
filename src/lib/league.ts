// JIMULATOR 2v2 Sim Golf League rules: gross 18-hole scoring for the five fixed formats,
// event finishing order with the commissioner's tie rulings, 10/7/5/3 team points,
// and season standings with the official tiebreakers.
// db/migrations/002_scoring.sql implements the same scoring in the database;
// tests/db.test.ts checks that the two agree.
import type { Card, EventFormat, EventResult, LeagueEvent, Pairing, Snapshot, Team, TieOrder } from './types';

export const HOLES = 18;
export const EVENT_POINTS = [10, 7, 5, 3];
export const TEAM_COUNT = 4;

export const FORMAT_LABEL: Record<EventFormat, string> = {
  scramble: '2-Person Scramble',
  alt_shot: 'Alternate Shot (Foursomes)',
  stroke_aggregate: 'Individual Stroke Play',
  best_ball: '2-Person Best Ball',
  match_play: 'Individual Match Play Championship',
};

/** The five events are fixed by the rules. */
export const EVENT_FORMATS: EventFormat[] = ['scramble', 'alt_shot', 'stroke_aggregate', 'best_ball', 'match_play'];

export const FORMAT_RULES: Record<EventFormat, string[]> = {
  scramble: [
    'Both teammates hit a shot.',
    'Select the best shot.',
    'Both players hit their next shot from that location.',
    'Continue until the ball is holed.',
    'Lowest total team score wins.',
  ],
  alt_shot: [
    'Teammates alternate hitting the same golf ball.',
    'One player tees off on odd-numbered holes; the other tees off on even-numbered holes.',
    'Players continue alternating shots until the ball is holed.',
    'Lowest total team score wins.',
  ],
  stroke_aggregate: [
    'Both teammates play their own ball for 18 holes.',
    'Each golfer completes their own round.',
    "Both golfers' gross scores are added together.",
    'Lowest combined team score wins.',
  ],
  best_ball: [
    'Both golfers play their own ball.',
    'On each hole, use the lower gross score between the two teammates.',
    'Add the 18 selected hole scores together.',
    'Lowest team score wins.',
  ],
  match_play: [
    'Each golfer competes individually against golfers from the other 3 teams.',
    'Each golfer plays 3 head-to-head matches.',
    'Win = 1 match point. Tie = 0.5 match points. Loss = 0 match points.',
    "Each team's individual match points are combined to determine its final event standing.",
  ],
};

/** Scramble and alternate shot: one card per team. The others: one card per golfer. */
export const isTeamCard = (f: EventFormat) => f === 'scramble' || f === 'alt_shot';
/** Event 5 ranks by match points (higher is better); the rest by gross (lower is better). */
export const higherIsBetter = (f: EventFormat) => f === 'match_play';

export const holesPlayed = (h: (number | null)[]) => h.filter((x) => x != null).length;
export const total = (h: (number | null)[]) => h.reduce<number>((t, x) => t + (x ?? 0), 0);
const complete = (c: Card | undefined) => !!c && c.status === 'completed' && holesPlayed(c.hole_scores) === HOLES;

// ---------------------------------------------------------------------------
// Event 5: matches from separate rounds, hole by hole
// ---------------------------------------------------------------------------

export interface Match {
  a: string; // player ids
  b: string;
  team_a: string;
  team_b: string;
  /** Holes won by a minus holes won by b (both rounds complete). */
  margin: number;
  winner: string | null; // null = halved or no result
  forfeit: boolean;
  result: 'played' | 'forfeit' | 'no_result';
  points_a: number;
  points_b: number;
}

/** The 12 matches: for each pair of teams, A vs A and B vs B, or A vs B and B vs A if swapped. */
export function matchList(teams: Team[], pairings: Pairing[], eventId: string): { a: string; b: string; team_a: string; team_b: string }[] {
  const sorted = [...teams].sort((x, y) => x.team_number - y.team_number);
  const out: { a: string; b: string; team_a: string; team_b: string }[] = [];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const x = sorted[i];
      const y = sorted[j];
      const swap = pairings.find((p) => p.event_id === eventId && ((p.team_x === x.id && p.team_y === y.id) || (p.team_x === y.id && p.team_y === x.id)))?.swap ?? false;
      out.push({ a: x.player_a, b: swap ? y.player_b : y.player_a, team_a: x.id, team_b: y.id });
      out.push({ a: x.player_b, b: swap ? y.player_a : y.player_b, team_a: x.id, team_b: y.id });
    }
  }
  return out;
}

export function playMatch(ca: Card | undefined, cb: Card | undefined): Pick<Match, 'margin' | 'winner' | 'forfeit' | 'result' | 'points_a' | 'points_b'> & { aWins: boolean | null } {
  const okA = complete(ca);
  const okB = complete(cb);
  if (okA && okB) {
    let margin = 0;
    for (let h = 0; h < HOLES; h++) margin += Math.sign(cb!.hole_scores[h]! - ca!.hole_scores[h]!);
    const aWins = margin > 0 ? true : margin < 0 ? false : null;
    return {
      margin, winner: null, forfeit: false, result: 'played', aWins,
      points_a: aWins === true ? 1 : aWins === null ? 0.5 : 0,
      points_b: aWins === false ? 1 : aWins === null ? 0.5 : 0,
    };
  }
  if (okA !== okB) {
    // A golfer without a complete round loses the match.
    return { margin: 0, winner: null, forfeit: true, result: 'forfeit', aWins: okA, points_a: okA ? 1 : 0, points_b: okB ? 1 : 0 };
  }
  return { margin: 0, winner: null, forfeit: false, result: 'no_result', aWins: null, points_a: 0, points_b: 0 };
}

export function matches(s: Pick<Snapshot, 'teams' | 'pairings' | 'cards'>, eventId: string): Match[] {
  const card = (pid: string) => s.cards.find((c) => c.event_id === eventId && c.player_id === pid);
  return matchList(s.teams, s.pairings, eventId).map((m) => {
    const r = playMatch(card(m.a), card(m.b));
    return { ...m, ...r, winner: r.aWins === true ? m.a : r.aWins === false ? m.b : null };
  });
}

// ---------------------------------------------------------------------------
// Team score for an event
// ---------------------------------------------------------------------------

export interface TeamScore {
  team_id: string;
  /** Gross total (lower is better) or match points (higher is better). Null = no complete score. */
  score: number | null;
  /** Every card for this team has a final status (completed / dnf / dna). */
  resolved: boolean;
}

export function teamScore(s: Pick<Snapshot, 'teams' | 'pairings' | 'cards'>, e: Pick<LeagueEvent, 'id' | 'format'>, team: Team): TeamScore {
  const cards = s.cards.filter((c) => c.event_id === e.id && c.team_id === team.id);
  const resolved = cards.length > 0 && cards.every((c) => c.status !== 'pending');
  const byPlayer = (pid: string) => cards.find((c) => c.player_id === pid);
  switch (e.format) {
    case 'scramble':
    case 'alt_shot': {
      const c = cards.find((x) => x.player_id == null);
      return { team_id: team.id, score: complete(c) ? total(c!.hole_scores) : null, resolved };
    }
    case 'stroke_aggregate': {
      const a = byPlayer(team.player_a);
      const b = byPlayer(team.player_b);
      return { team_id: team.id, score: complete(a) && complete(b) ? total(a!.hole_scores) + total(b!.hole_scores) : null, resolved };
    }
    case 'best_ball': {
      const rounds = [byPlayer(team.player_a), byPlayer(team.player_b)].filter((c) => c && c.status !== 'dna') as Card[];
      let sum = 0;
      for (let h = 0; h < HOLES; h++) {
        const scores = rounds.map((c) => c.hole_scores[h]).filter((x): x is number => x != null);
        if (!scores.length) return { team_id: team.id, score: null, resolved };
        sum += Math.min(...scores);
      }
      return { team_id: team.id, score: sum, resolved };
    }
    case 'match_play': {
      let pts = 0;
      for (const m of matches(s, e.id)) {
        if (m.team_a === team.id) pts += m.points_a;
        if (m.team_b === team.id) pts += m.points_b;
      }
      return { team_id: team.id, score: pts, resolved };
    }
  }
}

// ---------------------------------------------------------------------------
// Event finishing order and points
// ---------------------------------------------------------------------------

export interface EventOutcome {
  scores: TeamScore[];
  /** Finishing order once every tie has a ruling; partial while ties are open. */
  results: Omit<EventResult, 'event_id'>[];
  /** Groups of teams level on score (or all without a complete score) that need the commissioner's order. */
  ties: { team_ids: string[]; places: number[]; ruled: boolean }[];
  blockers: string[];
}

/**
 * Rank the four teams. Teams with a complete score come first, best score first.
 * Teams level on score, and teams without a complete score, are ordered by the
 * commissioner's tiebreak ruling. Positions 1–4 earn 10 / 7 / 5 / 3; a team
 * without a complete score earns nothing.
 */
export function eventOutcome(s: Pick<Snapshot, 'teams' | 'pairings' | 'cards' | 'tieOrders' | 'rounds'>, e: LeagueEvent): EventOutcome {
  const teams = [...s.teams].sort((a, b) => a.team_number - b.team_number);
  const scores = teams.map((t) => teamScore(s, e, t));
  const better = higherIsBetter(e.format) ? (a: number, b: number) => b - a : (a: number, b: number) => a - b;
  const done = scores.filter((x) => x.score != null).sort((a, b) => better(a.score!, b.score!));
  const missing = scores.filter((x) => x.score == null);

  const groups: TeamScore[][] = [];
  for (const x of done) {
    const last = groups[groups.length - 1];
    if (last && last[0].score === x.score) last.push(x);
    else groups.push([x]);
  }
  if (missing.length) groups.push(missing);

  const order = (tid: string) => s.tieOrders.find((o) => o.event_id === e.id && o.team_id === tid)?.tiebreak;
  const ties: EventOutcome['ties'] = [];
  const results: Omit<EventResult, 'event_id'>[] = [];
  let place = 1;
  for (const g of groups) {
    const places = g.map((_, i) => place + i);
    let ordered = g;
    if (g.length > 1) {
      const ruled = g.every((x) => order(x.team_id) != null) && new Set(g.map((x) => order(x.team_id))).size === g.length;
      ties.push({ team_ids: g.map((x) => x.team_id), places, ruled });
      if (ruled) ordered = [...g].sort((a, b) => order(a.team_id)! - order(b.team_id)!);
    }
    ordered.forEach((x, i) => {
      const position = place + i;
      results.push({
        team_id: x.team_id,
        position,
        score: x.score,
        points: x.score == null ? 0 : EVENT_POINTS[position - 1] ?? 0,
        completed: x.score != null,
        tied: g.length > 1,
      });
    });
    place += g.length;
  }

  const blockers: string[] = [];
  const name = (tid: string) => teams.find((t) => t.id === tid)?.name ?? 'A team';
  const unsubmitted = teams.filter((t) => s.rounds.find((r) => r.event_id === e.id && r.team_id === t.id)?.status !== 'submitted');
  if (unsubmitted.length) blockers.push(`Waiting on ${unsubmitted.map((t) => t.name).join(', ')} to finish and submit.`);
  if (scores.some((x) => !x.resolved)) blockers.push('Every scorecard must be marked completed, did not finish, or did not play.');
  for (const t of ties.filter((x) => !x.ruled)) {
    const ord = (n: number) => ['1st', '2nd', '3rd', '4th'][n - 1];
    blockers.push(`${t.team_ids.map(name).join(' and ')} are tied for ${t.places.map(ord).join('–')}. Set the tiebreak order.`);
  }
  return { scores, results, ties, blockers };
}

// ---------------------------------------------------------------------------
// Season standings
// ---------------------------------------------------------------------------

export interface StandingRow {
  team: Team;
  points: number;
  wins: number;
  positionSum: number;
  event5Position: number | null;
  eventsPlayed: number;
  rank: number;
  tied: boolean;
  decidedBy: string | null;
}

const BREAKERS: { label: string; cmp: (a: StandingRow, b: StandingRow) => number }[] = [
  { label: 'points', cmp: (a, b) => b.points - a.points },
  { label: 'most event victories', cmp: (a, b) => b.wins - a.wins },
  { label: 'best combined finishing positions', cmp: (a, b) => a.positionSum - b.positionSum },
  { label: 'best Event 5 result', cmp: (a, b) => (a.event5Position ?? 99) - (b.event5Position ?? 99) },
];

export function seasonStandings(teams: Team[], events: LeagueEvent[], results: EventResult[]): StandingRow[] {
  const published = events.filter((e) => e.status === 'published');
  const ids = new Set(published.map((e) => e.id));
  const ev5 = published.find((e) => e.event_number === 5);
  const rows: StandingRow[] = teams.map((team) => {
    const mine = results.filter((r) => r.team_id === team.id && ids.has(r.event_id));
    return {
      team,
      points: mine.reduce((t, r) => t + r.points, 0),
      wins: mine.filter((r) => r.position === 1).length,
      positionSum: mine.reduce((t, r) => t + r.position, 0),
      event5Position: ev5 ? mine.find((r) => r.event_id === ev5.id)?.position ?? null : null,
      eventsPlayed: mine.length,
      rank: 0,
      tied: false,
      decidedBy: null,
    };
  });
  rows.sort((a, b) => {
    for (const br of BREAKERS) {
      const c = br.cmp(a, b);
      if (c !== 0) return c;
    }
    return a.team.team_number - b.team.team_number;
  });
  rows.forEach((r, i) => {
    const prev = rows[i - 1];
    if (!prev) return void (r.rank = 1);
    const br = BREAKERS.find((b) => b.cmp(prev, r) !== 0);
    if (!br) {
      r.rank = prev.rank;
      r.tied = prev.tied = true;
    } else {
      r.rank = i + 1;
      if (br.label !== 'points') r.decidedBy = br.label;
    }
  });
  return rows;
}

// ---------------------------------------------------------------------------
// Entry fees
// ---------------------------------------------------------------------------

export const potSummary = (fee: number, golfers: number, paid: number) => ({
  expected: fee * golfers,
  collected: fee * paid,
  paid,
  golfers,
});

// ---------------------------------------------------------------------------
// Helpers for screens
// ---------------------------------------------------------------------------

export const teamOf = (teams: Team[], playerId: string) => teams.find((t) => t.player_a === playerId || t.player_b === playerId);

/** Cards a format needs for one team. */
export function cardSlots(format: EventFormat, team: Team): (string | null)[] {
  return isTeamCard(format) ? [null] : [team.player_a, team.player_b];
}

export function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export const sortTieOrders = (orders: TieOrder[]) => [...orders].sort((a, b) => a.tiebreak - b.tiebreak);
