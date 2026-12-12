// JIMULATOR 2v2 Sim Golf League rules: gross 18-hole scoring for the five fixed formats,
// event finishing order with the commissioner's tie rulings, 10/7/5/3 team points,
// and season standings with the official tiebreakers.
// db/migrations/002_scoring.sql implements the same scoring in the database;
// tests/db.test.ts checks that the two agree.
import type { Card, EventFormat, EventResult, LeagueEvent, Pairing, Showdown, Snapshot, Team, TieOrder } from './types';

export const HOLES = 18;
export const EVENT_POINTS = [10, 7, 5, 3];
export const TEAM_COUNT = 4;

export const FORMAT_LABEL: Record<EventFormat, string> = {
  scramble: '2-Person Scramble',
  alt_shot: 'Alternate Shot',
  stroke_aggregate: 'Individual Stroke Play',
  best_ball: '2-Person Best Ball',
  match_play: 'Individual Match Play Championship',
};

/** Every format an event can use. */
export const EVENT_FORMATS: EventFormat[] = ['scramble', 'alt_shot', 'stroke_aggregate', 'best_ball', 'match_play'];

/** The official five events. The commissioner can change any of them before it is locked. */
export const OFFICIAL_EVENTS: { format: EventFormat; holes: 9 | 18; title: string }[] = [
  { format: 'scramble', holes: 18, title: '18-Hole 2-Person Scramble' },
  { format: 'alt_shot', holes: 18, title: '18-Hole Alternate Shot' },
  { format: 'stroke_aggregate', holes: 9, title: '9-Hole Individual Stroke Play (Combined Team Score)' },
  { format: 'best_ball', holes: 18, title: '18-Hole 2-Person Best Ball' },
  { format: 'scramble', holes: 9, title: '9-Hole Scramble Championship' },
];

/** The default title for a format and length, e.g. "9-Hole Individual Stroke Play". */
export const defaultTitle = (format: EventFormat, holes: number) => `${holes}-Hole ${FORMAT_LABEL[format]}`;
/** The event's title without the "Event N – " prefix. */
export const eventTitle = (e: Pick<LeagueEvent, 'name' | 'event_number' | 'format' | 'holes'>) =>
  e.name.replace(/^Event\s+\d+\s*[–-]\s*/, '').trim() || defaultTitle(e.format, e.holes);
export const fullEventName = (n: number, title: string) => `Event ${n} – ${title}`;

export function rulesFor(format: EventFormat, holes: number): string[] {
  const all = `all ${holes} holes`;
  switch (format) {
    case 'scramble':
      return [
        'Both teammates hit a tee shot.',
        'Select the best shot.',
        'Both players hit from the selected location.',
        'Continue until the ball is holed.',
        `Repeat for ${all}.`,
        'Lowest team gross score wins.',
      ];
    case 'alt_shot':
      return [
        'Teammates alternate hitting the same golf ball.',
        'One player tees off on odd-numbered holes.',
        'The other player tees off on even-numbered holes.',
        'Continue alternating shots until the ball is holed.',
        `Complete ${all}.`,
        'Lowest team gross score wins.',
      ];
    case 'stroke_aggregate':
      return [
        `Each teammate plays their own individual ball for ${holes} holes.`,
        `Both golfers complete their own separate ${holes}-hole round.`,
        "Record each player's gross score.",
        `Add both players' ${holes}-hole scores together.`,
        ...(holes === 9 ? ["The combined score represents the team's 18-hole total. Example: Player 1 shoots 42, Player 2 shoots 45, combined team score 87."] : []),
        'Lowest combined team gross score wins.',
      ];
    case 'best_ball':
      return [
        'Both teammates play their own individual ball.',
        `Each player completes ${all}.`,
        'Use the lower gross score between the two players on each hole.',
        `Add the ${holes} selected hole scores together.`,
        'Lowest team total wins.',
      ];
    case 'match_play':
      return [
        'Each golfer competes individually against golfers from the other 3 teams.',
        'Each golfer plays 3 head-to-head matches, hole by hole.',
        'Win = 1 match point. Tie = 0.5 match points. Loss = 0 match points.',
        "Each team's individual match points are combined to determine its final event standing.",
      ];
  }
}

/** Scramble and alternate shot: one card per team. The others: one card per golfer. */
export const isTeamCard = (f: EventFormat) => f === 'scramble' || f === 'alt_shot';
/** Event 5 ranks by match points (higher is better); the rest by gross (lower is better). */
export const higherIsBetter = (f: EventFormat) => f === 'match_play';

export const holesPlayed = (h: (number | null)[]) => h.filter((x) => x != null).length;
export const total = (h: (number | null)[]) => h.reduce<number>((t, x) => t + (x ?? 0), 0);
/** A finished round: every hole of the event scored, nothing beyond it. */
export const isComplete = (hole_scores: (number | null)[], holes: number) =>
  hole_scores.slice(0, holes).every((x) => x != null) && hole_scores.slice(holes).every((x) => x == null);
const complete = (c: Card | undefined, holes: number) =>
  !!c && c.status === 'completed' && (c.gross_total != null || isComplete(c.hole_scores, holes));
/** A round's gross: the entered total, or the holes added up. */
export const cardTotal = (c: Pick<Card, 'hole_scores' | 'gross_total'>) => c.gross_total ?? total(c.hole_scores);
/** Formats where a total alone is enough (no hole-by-hole comparison). */
export const totalOnlyAllowed = (f: EventFormat) => f === 'scramble' || f === 'alt_shot' || f === 'stroke_aggregate';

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

export function playMatch(ca: Card | undefined, cb: Card | undefined, holes = HOLES): Pick<Match, 'margin' | 'winner' | 'forfeit' | 'result' | 'points_a' | 'points_b'> & { aWins: boolean | null } {
  const okA = complete(ca, holes);
  const okB = complete(cb, holes);
  if (okA && okB) {
    let margin = 0;
    for (let h = 0; h < holes; h++) margin += Math.sign(cb!.hole_scores[h]! - ca!.hole_scores[h]!);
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

export function matches(s: Pick<Snapshot, 'teams' | 'pairings' | 'cards'>, eventId: string, holes = HOLES): Match[] {
  const card = (pid: string) => s.cards.find((c) => c.event_id === eventId && c.player_id === pid);
  return matchList(s.teams, s.pairings, eventId).map((m) => {
    const r = playMatch(card(m.a), card(m.b), holes);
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

export function teamScore(s: Pick<Snapshot, 'teams' | 'pairings' | 'cards'>, e: Pick<LeagueEvent, 'id' | 'format' | 'holes'>, team: Team): TeamScore {
  const n = e.holes ?? HOLES;
  const cards = s.cards.filter((c) => c.event_id === e.id && c.team_id === team.id);
  const resolved = cards.length > 0 && cards.every((c) => c.status !== 'pending');
  const byPlayer = (pid: string) => cards.find((c) => c.player_id === pid);
  switch (e.format) {
    case 'scramble':
    case 'alt_shot': {
      const c = cards.find((x) => x.player_id == null);
      return { team_id: team.id, score: complete(c, n) ? cardTotal(c!) : null, resolved };
    }
    case 'stroke_aggregate': {
      const a = byPlayer(team.player_a);
      const b = byPlayer(team.player_b);
      return { team_id: team.id, score: complete(a, n) && complete(b, n) ? cardTotal(a!) + cardTotal(b!) : null, resolved };
    }
    case 'best_ball': {
      const rounds = [byPlayer(team.player_a), byPlayer(team.player_b)].filter((c) => c && c.status !== 'dna') as Card[];
      let sum = 0;
      for (let h = 0; h < n; h++) {
        const scores = rounds.map((c) => c.hole_scores[h]).filter((x): x is number => x != null);
        if (!scores.length) return { team_id: team.id, score: null, resolved };
        sum += Math.min(...scores);
      }
      return { team_id: team.id, score: sum, resolved };
    }
    case 'match_play': {
      let pts = 0;
      for (const m of matches(s, e.id, n)) {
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

// ---------------------------------------------------------------------------
// Showdowns: head-to-head matchups inside an event, for bragging rights only
// ---------------------------------------------------------------------------

export type ShowdownStatus = 'waiting' | 'live' | 'decided' | 'final';

export interface ShowdownState {
  showdown: Showdown;
  /** Each side's event score once known (gross, or match points); null = not in yet or no complete score. */
  x: number | null;
  y: number | null;
  xIn: boolean;
  yIn: boolean;
  /** waiting: neither has played · live: one is in · decided: both in, not official yet · final: results published. */
  status: ShowdownStatus;
  winner: string | null;
  halved: boolean;
}

export function showdownState(
  s: Pick<Snapshot, 'showdownScores' | 'results'>,
  e: Pick<LeagueEvent, 'id' | 'format' | 'status'>,
  sd: Showdown,
): ShowdownState {
  const official = e.status === 'published';
  const find = (team: string) =>
    official
      ? s.results.find((r) => r.event_id === e.id && r.team_id === team)
      : s.showdownScores.find((r) => r.event_id === e.id && r.team_id === team);
  const rx = find(sd.team_x);
  const ry = find(sd.team_y);
  const x = rx?.score ?? null;
  const y = ry?.score ?? null;
  const xIn = !!rx;
  const yIn = !!ry;
  const status: ShowdownStatus = official ? 'final' : xIn && yIn ? 'decided' : xIn || yIn ? 'live' : 'waiting';
  let winner: string | null = null;
  let halved = false;
  if (status === 'decided' || status === 'final') {
    if (x != null && y != null) {
      const d = higherIsBetter(e.format) ? y - x : x - y; // < 0 means x is better
      if (d === 0) halved = true;
      else winner = d < 0 ? sd.team_x : sd.team_y;
    } else if (x != null) winner = sd.team_x;
    else if (y != null) winner = sd.team_y;
  }
  return { showdown: sd, x, y, xIn, yIn, status, winner, halved };
}

/** Each team's showdown record (won–lost–halved) across the season's decided and official showdowns. */
export function showdownRecords(s: Pick<Snapshot, 'showdowns' | 'showdownScores' | 'results' | 'teams'>, events: LeagueEvent[]) {
  const rec = new Map(s.teams.map((t) => [t.id, { won: 0, lost: 0, halved: 0 }]));
  for (const e of events) {
    for (const sd of s.showdowns.filter((d) => d.event_id === e.id)) {
      const st = showdownState(s, e, sd);
      if (st.status !== 'decided' && st.status !== 'final') continue;
      const rx = rec.get(sd.team_x);
      const ry = rec.get(sd.team_y);
      if (!rx || !ry) continue;
      if (st.halved || !st.winner) {
        rx.halved++;
        ry.halved++;
      } else if (st.winner === sd.team_x) {
        rx.won++;
        ry.lost++;
      } else {
        ry.won++;
        rx.lost++;
      }
    }
  }
  return rec;
}

/** The live showdown scores the public may see: submitted rounds of teams in a showdown (match play waits for all four). */
export function liveShowdownScores(s: Pick<Snapshot, 'events' | 'showdowns' | 'rounds' | 'teams' | 'pairings' | 'cards'>): Snapshot['showdownScores'] {
  const out: Snapshot['showdownScores'] = [];
  for (const e of s.events) {
    const sds = s.showdowns.filter((d) => d.event_id === e.id);
    if (!sds.length) continue;
    const submitted = (team: string) => s.rounds.some((r) => r.event_id === e.id && r.team_id === team && r.status === 'submitted');
    if (e.format === 'match_play' && !s.teams.every((t) => submitted(t.id))) continue;
    for (const t of s.teams) {
      if (!sds.some((d) => d.team_x === t.id || d.team_y === t.id) || !submitted(t.id)) continue;
      out.push({ event_id: e.id, team_id: t.id, score: teamScore(s, e, t).score });
    }
  }
  return out;
}
