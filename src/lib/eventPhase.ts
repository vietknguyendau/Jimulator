import type { LeagueEvent, TeamRound } from './types';

export type EventPhase =
  | { kind: 'unscheduled'; label: string }
  | { kind: 'scheduled'; label: string }
  | { kind: 'in_progress'; label: string; played: number }
  | { kind: 'awaiting_results'; label: string }
  | { kind: 'official'; label: string };

/** Public state of an event. Scores stay private in every phase except 'official'. */
export function eventPhase(e: LeagueEvent, rounds: TeamRound[], teamCount = 4): EventPhase {
  if (e.status === 'published') return { kind: 'official', label: 'Official results' };
  const mine = rounds.filter((r) => r.event_id === e.id);
  const played = mine.filter((r) => r.status === 'submitted').length;
  if (played >= teamCount) return { kind: 'awaiting_results', label: 'Results pending' };
  if (played > 0) return { kind: 'in_progress', label: `${played} of ${teamCount} teams played`, played };
  if (mine.some((r) => r.play_date)) return { kind: 'scheduled', label: 'Scheduled' };
  return { kind: 'unscheduled', label: 'Not scheduled' };
}
