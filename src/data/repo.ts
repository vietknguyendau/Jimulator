import type { CardStatus, EventFormat, LeagueEvent, LeagueSettings, Player, SimSettings, Snapshot, Team } from '../lib/types';
import { totalOnlyAllowed } from '../lib/league';

export interface Login {
  id: string;
  username: string;
  created_at: string;
  /** The login you're signed in with. */
  you: boolean;
}

export type EventSetupPatch = Partial<Pick<LeagueEvent, 'name' | 'format' | 'holes' | 'course_name' | 'tees' | 'par'> & { sim_settings: SimSettings }>;

/** Everything the screens need from storage. Implemented by the league server (production, see api/) and a local demo store. */
export interface Repo {
  readonly mode: 'server' | 'demo';
  load(): Promise<Snapshot>;
  currentUser(): Promise<{ email: string } | null>;
  isCommissioner(): Promise<boolean>;
  signIn(username: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  changePassword(current: string, next: string): Promise<void>;
  /** True when no commissioner login exists yet, so the first visitor to the office creates one. */
  needsSetup(): Promise<boolean>;
  createFirstLogin(username: string, password: string): Promise<void>;
  listLogins(): Promise<Login[]>;
  addLogin(username: string, password: string): Promise<void>;
  removeLogin(id: string): Promise<void>;
  resetLoginPassword(id: string, password: string): Promise<void>;

  updateSettings(patch: Partial<Pick<LeagueSettings, 'league_name' | 'entry_fee' | 'payout_note'>>): Promise<void>;
  savePlayer(p: Pick<Player, 'id' | 'name' | 'handicap_index'>): Promise<void>;
  saveTeam(t: Pick<Team, 'id' | 'name' | 'player_a' | 'player_b'>): Promise<void>;
  setFee(playerId: string, paid: boolean): Promise<void>;

  updateEvent(eventId: string, patch: EventSetupPatch): Promise<void>;
  scheduleRound(eventId: string, teamId: string, date: string | null, time: string | null): Promise<void>;
  setPairing(eventId: string, teamX: string, teamY: string, swap: boolean): Promise<void>;
  lockEvent(eventId: string): Promise<void>;
  unlockEvent(eventId: string): Promise<void>;

  /** Save a scorecard: hole-by-hole, or (with `grossTotal`) just the round's total where the format allows it. */
  saveCard(cardId: string, holes: (number | null)[], status: CardStatus, grossTotal?: number | null): Promise<void>;
  submitRound(eventId: string, teamId: string): Promise<void>;
  reopenRound(eventId: string, teamId: string): Promise<void>;
  /** Replace an event's showdowns (head-to-head matchups). Each team at most once per event. */
  setShowdowns(eventId: string, pairs: { team_x: string; team_y: string }[]): Promise<void>;
  /** The commissioner's order for tied teams (1 = finishes ahead). Replaces any earlier ruling for the event. */
  setTieOrder(eventId: string, order: { team_id: string; tiebreak: number }[]): Promise<void>;
  publishEvent(eventId: string): Promise<void>;
  unpublishEvent(eventId: string): Promise<void>;
}

/** Shape checks; with `eventHoles`, also that a completed round has exactly that event's holes. */
export function checkCard(holes: (number | null)[], status: CardStatus, eventHoles?: number, totalGiven = false): void {
  if (holes.length !== 18) throw new Error('A scorecard has 18 slots.');
  for (const h of holes) if (h != null && (!Number.isInteger(h) || h < 1 || h > 20)) throw new Error('Hole scores must be 1–20 strokes.');
  const played = holes.filter((h) => h != null).length;
  if (eventHoles != null) {
    if (holes.slice(eventHoles).some((h) => h != null)) throw new Error(`This event is ${eventHoles} holes.`);
    if (status === 'completed' && played !== eventHoles && !totalGiven) throw new Error(`A completed round needs all ${eventHoles} holes.`);
  }
  if (status === 'dna' && played > 0) throw new Error("A golfer or team that did not play can't have hole scores.");
}

export function checkTotal(grossTotal: number | null | undefined, holes: (number | null)[], status: CardStatus, eventHoles: number, format: EventFormat): void {
  if (grossTotal == null) return;
  if (!totalOnlyAllowed(format)) throw new Error('Best ball and match play are scored hole by hole, so enter every hole.');
  if (holes.some((h) => h != null)) throw new Error('Enter either a total or hole-by-hole scores, not both.');
  if (status !== 'completed') throw new Error('A total is only for a completed round.');
  if (!Number.isInteger(grossTotal) || grossTotal < eventHoles || grossTotal > eventHoles * 20) {
    throw new Error(`A ${eventHoles}-hole total must be between ${eventHoles} and ${eventHoles * 20}.`);
  }
}

export function checkShowdowns(pairs: { team_x: string; team_y: string }[], teamIds: string[]): void {
  const seen = new Set<string>();
  for (const p of pairs) {
    if (!teamIds.includes(p.team_x) || !teamIds.includes(p.team_y)) throw new Error('Pick two teams for each showdown.');
    if (p.team_x === p.team_y) throw new Error("A team can't face itself.");
    for (const t of [p.team_x, p.team_y]) {
      if (seen.has(t)) throw new Error('A team can only be in one showdown per event.');
      seen.add(t);
    }
  }
}

export function checkTime(date: string | null, time: string | null): void {
  if (date != null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Enter a valid date.');
  if (time != null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Enter a valid start time.');
}
