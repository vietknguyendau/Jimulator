// JIMULATOR 2v2 Sim Golf League — data shapes. These mirror the tables in db/migrations.

export type EventFormat = 'scramble' | 'alt_shot' | 'stroke_aggregate' | 'best_ball' | 'match_play';

export interface LeagueSettings {
  league_name: string;
  season_year: number;
  entry_fee: number; // per golfer
  payout_note: string; // e.g. "Prize pot and payouts to be determined"
  time_zone: string; // America/Chicago
}

export interface Player {
  id: string;
  name: string;
  /** Used only to build balanced teams. Never used for scoring. */
  handicap_index: number | null;
}

export interface Team {
  id: string;
  team_number: number; // 1..4
  name: string;
  player_a: string;
  player_b: string;
}

export interface SimSettings {
  green_speed: string;
  fairway_firmness: string;
  wind: string;
  putting: string;
  mulligans: string;
}

export type EventStatus = 'draft' | 'locked' | 'published';

export interface LeagueEvent {
  id: string;
  season_year: number;
  event_number: number; // 1..5
  format: EventFormat;
  /** 9 or 18. A 9-hole event uses holes 1–9 of the scorecard. */
  holes: 9 | 18;
  name: string;
  course_name: string;
  tees: string;
  /** Par for holes 1–18 (optional, for display). */
  par: (number | null)[] | null;
  sim_settings: SimSettings;
  status: EventStatus;
  locked_at: string | null;
  published_at: string | null;
}

/** Each team schedules its own round for each event. */
export interface TeamRound {
  event_id: string;
  team_id: string;
  play_date: string | null; // YYYY-MM-DD, Central
  start_time: string | null; // HH:MM, Central
  status: 'scheduled' | 'submitted';
  submitted_at: string | null;
}

export type CardStatus = 'pending' | 'completed' | 'dnf' | 'dna';

/**
 * An 18-hole gross scorecard. Scramble and alternate shot: one per team (player_id null).
 * Stroke play, best ball and match play: one per golfer. Private until the event is published.
 */
export interface Card {
  id: string;
  event_id: string;
  team_id: string;
  player_id: string | null;
  hole_scores: (number | null)[];
  /** Gross total entered without hole-by-hole scores (scramble, alternate shot, stroke play only). */
  gross_total?: number | null;
  status: CardStatus;
  updated_at: string;
}

/** Event 5: for each pair of teams, who plays whom. swap = false → A vs A and B vs B. */
export interface Pairing {
  event_id: string;
  team_x: string;
  team_y: string;
  swap: boolean;
}

/** The commissioner's ruling for teams tied in an event: lower = finishes ahead. */
export interface TieOrder {
  event_id: string;
  team_id: string;
  tiebreak: number;
}

export interface EventResult {
  event_id: string;
  team_id: string;
  position: number; // 1..4
  score: number | null; // gross total, or match points in Event 5
  points: number;
  completed: boolean;
  tied: boolean; // finishing place decided by the commissioner's tiebreak
}

export interface Fee {
  player_id: string;
  paid: boolean;
  paid_at: string | null;
}

/** A head-to-head matchup inside an event, for bragging rights (no championship points). */
export interface Showdown {
  event_id: string;
  team_x: string;
  team_y: string;
}

export interface Snapshot {
  settings: LeagueSettings;
  players: Player[];
  teams: Team[];
  events: LeagueEvent[];
  rounds: TeamRound[];
  /** Only the cards the viewer may see: the commissioner's, or published events'. */
  cards: Card[];
  pairings: Pairing[];
  tieOrders: TieOrder[];
  showdowns: Showdown[];
  /** Live showdown scores: a team's event score once its round is submitted (null = no complete score). */
  showdownScores: { event_id: string; team_id: string; score: number | null }[];
  results: EventResult[];
  /** Commissioner only. */
  fees: Fee[];
  /** Public: how many golfers have paid. */
  paidCount: number;
}
