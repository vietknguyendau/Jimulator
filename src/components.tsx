import type { ReactNode } from 'react';
import { useApp } from './app';
import type { EventPhase } from './lib/eventPhase';
import { ordinal } from './lib/league';
import { formatSessionDate, formatStartTime } from './lib/time';
import type { Snapshot, Team, TeamRound } from './lib/types';

export function Layout({ route, children }: { route: string[]; children: ReactNode }) {
  const { snap, repo } = useApp();
  const here = route[0] ?? '';
  const link = (to: string, label: string) => (
    <a href={`#/${to}`} className={here === to ? 'active' : ''} aria-current={here === to ? 'page' : undefined}>
      {label}
    </a>
  );
  return (
    <>
      <header className="site-header">
        <a href="#/" className="wordmark" aria-label="JIMULATOR home">
          <img src="/logo-badge.png" alt="" width="40" height="40" className="wm-badge" />
          <span className="wm-text-wrap"><span className="wm-text"><span className="wm-jim">JIM</span><span className="wm-ulator">ULATOR</span></span></span>
        </a>
        <nav>
          {link('', 'Home')}
          {link('standings', 'Standings')}
          {link('schedule', 'Schedule')}
          {link('rules', 'Rules')}
          {link('admin', 'Commissioner')}
        </nav>
      </header>
      {repo.mode === 'demo' && (
        <div className="demo-bar">
          Demo league — data lives in this browser. Connect the Neon database on Vercel to go live (see README).
        </div>
      )}
      <main>{children}</main>
      <footer className="site-footer">
        <span>{snap.settings.league_name}</span>
        <span>Five events. Four teams. Eight golfers. One championship.</span>
      </footer>
    </>
  );
}

export function PhaseBadge({ phase }: { phase: EventPhase }) {
  return <span className={`badge badge-${phase.kind}`}>{phase.label}</span>;
}

export const playerName = (snap: Snapshot, id: string | null) => (id ? snap.players.find((p) => p.id === id)?.name ?? 'Unknown' : '');
export const teamById = (snap: Snapshot, id: string) => snap.teams.find((t) => t.id === id);
export const teamName = (snap: Snapshot, id: string) => teamById(snap, id)?.name ?? 'Team';
export const teamPlayers = (snap: Snapshot, t: Team) => `${playerName(snap, t.player_a)} & ${playerName(snap, t.player_b)}`;
export const pos = (p: number | null, tied = false) => (p == null ? '—' : `${tied ? 'T' : ''}${ordinal(p)}`);
export const fmt = (n: number | null) => (n == null ? '—' : Number.isInteger(n) ? String(n) : n.toFixed(1));
export const money = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

export function roundsFor(snap: Snapshot, eventId: string): TeamRound[] {
  return snap.rounds
    .filter((r) => r.event_id === eventId)
    .sort((a, b) => (a.play_date ?? '9999').localeCompare(b.play_date ?? '9999') || (teamById(snap, a.team_id)?.team_number ?? 0) - (teamById(snap, b.team_id)?.team_number ?? 0));
}

export function TeeTime({ r }: { r: TeamRound }) {
  if (!r.play_date) return <span className="muted">Not scheduled</span>;
  return (
    <span>
      {formatSessionDate(r.play_date)}
      {r.start_time ? ` · ${formatStartTime(r.start_time)}` : ''}
    </span>
  );
}

export function Section({ title, kicker, children, actions }: { title: string; kicker?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card">
      <div className="card-head">
        <div>
          {kicker && <p className="eyebrow">{kicker}</p>}
          <h2>{title}</h2>
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
