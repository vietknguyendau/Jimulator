// Showdown: a fighting-game style "VS" card for a head-to-head matchup inside an event.
// Original design in the JIMULATOR colors: turf-green challenger on the left, LED-amber on the right.
import { useApp } from './app';
import { playerName, teamById } from './components';
import { eventTitle, higherIsBetter, showdownState, type ShowdownState } from './lib/league';
import type { LeagueEvent, Showdown, Snapshot } from './lib/types';

const STATUS_LABEL: Record<ShowdownState['status'], string> = {
  waiting: 'Ready',
  live: 'Live',
  decided: 'Both in',
  final: 'Final',
};

/**
 * "Health" left in each bar. Both start full; once both scores are in, the loser's bar drains
 * by how far behind they finished (a stroke or a match point takes a big bite, for drama).
 */
function health(st: ShowdownState, side: 'x' | 'y', hi: boolean): number {
  if (st.status !== 'decided' && st.status !== 'final') return 100;
  const me = side === 'x' ? st.x : st.y;
  const them = side === 'x' ? st.y : st.x;
  if (st.halved) return 50;
  if (me == null) return 0;
  if (them == null) return 100;
  const behind = hi ? them - me : me - them;
  if (behind <= 0) return 100;
  return Math.max(8, 100 - behind * (hi ? 22 : 12));
}

const fmtScore = (n: number | null, hi: boolean) => (n == null ? '—' : hi ? `${Number.isInteger(n) ? n : n.toFixed(1)}` : String(n));

function Fighter({ snap, e, st, side }: { snap: Snapshot; e: LeagueEvent; st: ShowdownState; side: 'x' | 'y' }) {
  const hi = higherIsBetter(e.format);
  const teamId = side === 'x' ? st.showdown.team_x : st.showdown.team_y;
  const t = teamById(snap, teamId);
  const score = side === 'x' ? st.x : st.y;
  const isIn = side === 'x' ? st.xIn : st.yIn;
  const won = st.winner === teamId;
  const lost = !!st.winner && !won;
  const hp = health(st, side, hi);
  return (
    <div className={`sd-fighter sd-${side} ${won ? 'sd-won' : ''} ${lost ? 'sd-lost' : ''}`}>
      <div className="sd-hp" aria-hidden="true">
        <div className="sd-hp-fill" style={{ width: `${hp}%` }} />
      </div>
      <p className="sd-tag">{side === 'x' ? 'Challenger 1' : 'Challenger 2'}</p>
      <p className="sd-team">{t?.name ?? 'Team'}</p>
      {t && <p className="sd-players">{playerName(snap, t.player_a)} <span>&amp;</span> {playerName(snap, t.player_b)}</p>}
      <p className="sd-score">
        {won && side === 'y' && <span className="sd-stamp">Wins!</span>}
        {isIn ? <span>{fmtScore(score, hi)}<small>{hi ? ' pts' : ''}</small></span> : <span className="sd-pending">{st.status === 'waiting' ? 'Yet to play' : 'Still to play'}</span>}
        {won && side === 'x' && <span className="sd-stamp">Wins!</span>}
      </p>
    </div>
  );
}

export function ShowdownCard({ e, sd, compact = false }: { e: LeagueEvent; sd: Showdown; compact?: boolean }) {
  const { snap } = useApp();
  const st = showdownState(snap, e, sd);
  const x = teamById(snap, sd.team_x)?.name ?? 'Team';
  const y = teamById(snap, sd.team_y)?.name ?? 'Team';
  const verdict = st.halved
    ? 'Draw'
    : st.winner
      ? `${teamById(snap, st.winner)?.name} wins`
      : st.status === 'waiting'
        ? 'Fight!'
        : 'Waiting on the other team';
  return (
    <article
      className={`showdown ${compact ? 'showdown-compact' : ''} sd-status-${st.status}`}
      aria-label={`Showdown: ${x} versus ${y}. ${verdict}.`}
    >
      <header className="sd-top">
        <span className="sd-round">Event {e.event_number} · {eventTitle(e)}</span>
        <span className={`sd-chip sd-chip-${st.status}`}>{STATUS_LABEL[st.status]}</span>
      </header>
      <div className="sd-arena">
        <Fighter snap={snap} e={e} st={st} side="x" />
        <div className="sd-vs" aria-hidden="true"><span>VS</span></div>
        <Fighter snap={snap} e={e} st={st} side="y" />
      </div>
      <footer className="sd-bottom">
        <span className={`sd-verdict ${st.halved ? 'sd-draw' : ''}`}>{verdict}</span>
        {st.status === 'decided' && <span className="sd-note">Unofficial until results are published</span>}
      </footer>
    </article>
  );
}

/** Every showdown for an event, or nothing if the commissioner hasn't set any. */
export function ShowdownList({ e, compact = false }: { e: LeagueEvent; compact?: boolean }) {
  const { snap } = useApp();
  const sds = snap.showdowns.filter((d) => d.event_id === e.id);
  if (!sds.length) return null;
  return (
    <div className={`showdown-list ${compact ? 'compact' : ''}`}>
      {sds.map((sd) => <ShowdownCard key={`${sd.team_x}-${sd.team_y}`} e={e} sd={sd} compact={compact} />)}
    </div>
  );
}
