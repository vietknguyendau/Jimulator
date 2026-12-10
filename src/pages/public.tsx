import { useApp } from '../app';
import { fmt, money, PhaseBadge, playerName, pos, roundsFor, Section, teamById, teamName, teamPlayers, TeeTime } from '../components';
import { eventPhase } from '../lib/eventPhase';
import {
  EVENT_POINTS, eventTitle, rulesFor, higherIsBetter, isTeamCard, matches, potSummary, seasonStandings, showdownRecords, total,
} from '../lib/league';
import { leagueToday } from '../lib/time';
import { ShowdownList } from '../showdown';
import type { LeagueEvent, Snapshot } from '../lib/types';

const seasonEvents = (snap: Snapshot) =>
  snap.events.filter((e) => e.season_year === snap.settings.season_year).sort((a, b) => a.event_number - b.event_number);

export function Dashboard() {
  const { snap } = useApp();
  const events = seasonEvents(snap);
  const standings = seasonStandings(snap.teams, events, snap.results);
  const published = events.filter((e) => e.status === 'published').length;
  const today = leagueToday();
  const next =
    events.find((e) => e.status !== 'published' && snap.rounds.some((r) => r.event_id === e.id && r.status !== 'submitted' && (r.play_date ?? '') >= today)) ??
    events.find((e) => e.status !== 'published');
  const leader = standings[0];
  const pot = potSummary(snap.settings.entry_fee, snap.players.length, snap.paidCount);

  return (
    <div className="stack">
      <section className="hero">
        <h1 className="sr-only">{snap.settings.league_name}</h1>
        <img className="hero-logo" src="/logo.jpg" width={1024} height={572} alt="JIMULATOR Golf Simulator League logo" />
        <p className="eyebrow hero-season">2v2 Sim Golf League · {published} of 5 events official</p>
        <div className="progress" aria-label={`${published} of 5 events complete`}>
          {events.map((e) => (
            <a key={e.id} href={`#/events/${e.event_number}`} className={`pip pip-${eventPhase(e, snap.rounds).kind}`} title={eventTitle(e)}>
              <span>{e.event_number}</span>
            </a>
          ))}
        </div>
        {leader && leader.points > 0 && (
          <p className="hero-leader">
            <span className="eyebrow">Leading</span> {leader.team.name} · <span className="led">{leader.points}</span> pts
          </p>
        )}
      </section>

      {next && <NextUp e={next} />}

      <Section title="Championship standings" kicker="Team points · 10 / 7 / 5 / 3 per event · max 50">
        <div className="table-wrap">
          <table className="board">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Team</th>
                <th scope="col" className="num">Pts</th>
                <th scope="col" className="num" title="Event victories">Wins</th>
                <th scope="col" className="num hide-sm" title="Combined finishing positions (lower is better)">Finishes</th>
              </tr>
            </thead>
            <tbody>
              {standings.map((r) => (
                <tr key={r.team.id}>
                  <td className="rank">{r.tied ? 'T' : ''}{r.rank}</td>
                  <td>
                    {r.team.name}
                    <span className="team-players"><br />{teamPlayers(snap, r.team)}</span>
                    {r.decidedBy && <span className="note" title={`Tiebreaker: ${r.decidedBy}`}> tiebreak</span>}
                  </td>
                  <td className="num led">{r.points}</td>
                  <td className="num">{r.wins}</td>
                  <td className="num muted hide-sm">{r.eventsPlayed ? r.positionSum : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="fine">Season ties: most event victories, then best combined finishing positions, then best Event 5 result. Only official results count. <a href="#/standings">Full standings →</a></p>
      </Section>

      <Section title="League pot" kicker={`${money(snap.settings.entry_fee)} entry per golfer`}>
        <p className="pot">
          <span className="led">{money(pot.collected)}</span> collected <span className="muted">of {money(pot.expected)} · {pot.paid} of {pot.golfers} golfers paid</span>
        </p>
        <p className="fine">{snap.settings.payout_note}</p>
      </Section>
    </div>
  );
}

function NextUp({ e }: { e: LeagueEvent }) {
  const { snap } = useApp();
  const phase = eventPhase(e, snap.rounds);
  return (
    <Section kicker={`Event ${e.event_number} of 5`} title={eventTitle(e)} actions={<PhaseBadge phase={phase} />}>
      {e.course_name && <p className="muted">{e.course_name} · {e.tees} tees</p>}
      <ul className="tee-list">
        {roundsFor(snap, e.id).map((r) => (
          <li key={r.team_id}>
            <strong>{teamName(snap, r.team_id)}</strong>
            <TeeTime r={r} />
            {r.status === 'submitted' && <span className="tick">Played ✓</span>}
          </li>
        ))}
      </ul>
      {phase.kind === 'in_progress' && <p className="pending-note">Scores stay private until all four teams have played and official results are published.{snap.showdowns.some((d) => d.event_id === e.id) ? ' Showdown scores appear as each team finishes.' : ''}</p>}
      <ShowdownList e={e} compact />
      <a className="btn" href={`#/events/${e.event_number}`}>Event details</a>
    </Section>
  );
}

export function Schedule() {
  const { snap } = useApp();
  return (
    <div className="stack">
      <header className="page-head">
        <p className="eyebrow">Season {snap.settings.season_year}</p>
        <h1>Schedule</h1>
        <p className="muted">Each team schedules and plays its round separately. Same course, tees and simulator settings for every team. All times Central.</p>
      </header>
      {seasonEvents(snap).map((e) => (
        <a key={e.id} href={`#/events/${e.event_number}`} className="card card-link">
          <div className="card-head">
            <div>
              <p className="eyebrow">Event {e.event_number}</p>
              <h2>{eventTitle(e)}</h2>
            </div>
            <PhaseBadge phase={eventPhase(e, snap.rounds)} />
          </div>
          {e.course_name ? <p className="muted small">{e.course_name} · {e.tees} tees</p> : <p className="muted small">Course to be announced</p>}
          <ul className="tee-list compact">
            {roundsFor(snap, e.id).map((r) => (
              <li key={r.team_id}>
                <strong>{teamName(snap, r.team_id)}</strong>
                <TeeTime r={r} />
                {r.status === 'submitted' && <span className="tick">✓</span>}
              </li>
            ))}
          </ul>
        </a>
      ))}
    </div>
  );
}

export function EventPage({ n }: { n: number }) {
  const { snap } = useApp();
  const e = seasonEvents(snap).find((x) => x.event_number === n);
  if (!e) return <p>Event not found.</p>;
  const phase = eventPhase(e, snap.rounds);
  const sim = e.sim_settings;
  return (
    <div className="stack">
      <header className="page-head">
        <p className="eyebrow">Event {e.event_number} of 5</p>
        <h1>{eventTitle(e)}</h1>
        <PhaseBadge phase={phase} />
      </header>

      {phase.kind === 'in_progress' && (
        <div className="pending-banner" role="status">
          <strong>{phase.label}.</strong> Scores stay private until all four teams have played and the commissioner publishes official results.
          {snap.showdowns.some((d) => d.event_id === e.id) && ' Showdown scores show as soon as each team finishes.'}
        </div>
      )}
      {phase.kind === 'awaiting_results' && (
        <div className="pending-banner" role="status"><strong>All four teams have played.</strong> Official results are coming soon.</div>
      )}

      {snap.showdowns.some((d) => d.event_id === e.id) && (
        <Section title="Showdowns" kicker="Head-to-head · bragging rights only, no championship points">
          <ShowdownList e={e} />
        </Section>
      )}

      {phase.kind === 'official' && <Results e={e} />}

      <Section title="Format" kicker="Gross scoring · no handicap adjustments">
        <ul>{rulesFor(e.format, e.holes).map((r) => <li key={r}>{r}</li>)}</ul>
      </Section>

      <Section title="Tee times" kicker="Each team plays separately · Central time">
        <ul className="tee-list">
          {roundsFor(snap, e.id).map((r) => {
            const t = teamById(snap, r.team_id)!;
            return (
              <li key={r.team_id}>
                <span>
                  <strong>{t.name}</strong>
                  <span className="team-players"><br />{teamPlayers(snap, t)}</span>
                </span>
                <TeeTime r={r} />
                {r.status === 'submitted' && <span className="tick">Played ✓</span>}
              </li>
            );
          })}
        </ul>
      </Section>

      <Section title="Course & simulator" kicker="Same for every team">
        {e.course_name ? (
          <dl className="facts">
            <dt>Course</dt><dd>{e.course_name}</dd>
            <dt>Tees</dt><dd>{e.tees}</dd>
            {e.par && e.par.every((p) => p != null) && (<><dt>Par</dt><dd>{total(e.par)}</dd></>)}
            {sim.green_speed && (<><dt>Green speed</dt><dd>{sim.green_speed}</dd></>)}
            {sim.fairway_firmness && (<><dt>Fairways</dt><dd>{sim.fairway_firmness}</dd></>)}
            {sim.wind && (<><dt>Wind</dt><dd>{sim.wind}</dd></>)}
            {sim.putting && (<><dt>Putting</dt><dd>{sim.putting}</dd></>)}
            {sim.mulligans && (<><dt>Mulligans</dt><dd>{sim.mulligans}</dd></>)}
          </dl>
        ) : (
          <p className="muted">Course to be announced.</p>
        )}
        {e.status !== 'draft' && <p className="fine">Setup locked: every team plays these settings.</p>}
      </Section>
    </div>
  );
}

function Results({ e }: { e: LeagueEvent }) {
  const { snap } = useApp();
  const rows = snap.results.filter((r) => r.event_id === e.id).sort((a, b) => a.position - b.position);
  const match = e.format === 'match_play';
  return (
    <>
      <Section title="Official results" kicker={match ? 'Team match points · most wins' : 'Gross · lowest team score wins'}>
        <div className="table-wrap">
          <table className="board">
            <thead>
              <tr>
                <th scope="col">Pos</th><th scope="col">Team</th>
                <th scope="col" className="num">{match ? 'Match pts' : 'Score'}</th><th scope="col" className="num">Pts</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const t = teamById(snap, r.team_id)!;
                return (
                  <tr key={r.team_id} className={r.completed ? '' : 'dim'}>
                    <td className="rank">{pos(r.position)}</td>
                    <td>
                      {t.name}
                      <span className="team-players"><br />{teamPlayers(snap, t)}</span>
                      {r.tied && <span className="note"> tie ruled</span>}
                    </td>
                    <td className="num">{r.completed ? fmt(r.score) : 'No score'}</td>
                    <td className="num led">{r.points}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="fine">
          Points: {EVENT_POINTS.join(' / ')} for 1st–4th. "Tie ruled" means the commissioner's tiebreaker set the order. A team without a complete score earns no points.
          {higherIsBetter(e.format) ? '' : ' No handicap adjustments.'}
        </p>
      </Section>
      {match ? <MatchCards e={e} /> : !isTeamCard(e.format) && <GolferTotals e={e} />}
    </>
  );
}

function GolferTotals({ e }: { e: LeagueEvent }) {
  const { snap } = useApp();
  const cards = snap.cards.filter((c) => c.event_id === e.id && c.player_id);
  return (
    <Section title="Golfers" kicker={`Each golfer's own ${e.holes}-hole gross`}>
      <div className="table-wrap">
        <table className="board">
          <thead><tr><th scope="col">Golfer</th><th scope="col">Team</th><th scope="col" className="num">Gross</th></tr></thead>
          <tbody>
            {cards
              .sort((a, b) => (a.status === 'completed' ? total(a.hole_scores) : 999) - (b.status === 'completed' ? total(b.hole_scores) : 999))
              .map((c) => (
                <tr key={c.id} className={c.status === 'completed' ? '' : 'dim'}>
                  <td>{playerName(snap, c.player_id)}</td>
                  <td className="muted">{teamName(snap, c.team_id)}</td>
                  <td className="num">{c.status === 'completed' ? total(c.hole_scores) : c.status === 'dnf' ? 'DNF' : 'Did not play'}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

function MatchCards({ e }: { e: LeagueEvent }) {
  const { snap } = useApp();
  const ms = matches(snap, e.id, e.holes);
  const verdict = (m: (typeof ms)[number]) => {
    if (m.result === 'no_result') return 'No result';
    if (!m.winner) return 'Halved';
    const how = m.forfeit ? 'by forfeit' : `${Math.abs(m.margin)} up`;
    return `${playerName(snap, m.winner)} ${how}`;
  };
  return (
    <Section title="Matches" kicker="12 head-to-head matches · win 1, tie ½, loss 0">
      <ul className="match-list">
        {ms.map((m, i) => (
          <li key={i}>
            <span className="muted small">{teamName(snap, m.team_a)} vs {teamName(snap, m.team_b)}</span>
            <strong>{playerName(snap, m.a)} vs {playerName(snap, m.b)}</strong>
            <span className="led">{verdict(m)}</span>
          </li>
        ))}
      </ul>
      <p className="fine">Matches are scored hole by hole from each golfer's own round, since teams play on different days. A golfer without a complete round loses the match.</p>
    </Section>
  );
}

export function Rules() {
  const { snap } = useApp();
  const fee = snap.settings.entry_fee;
  return (
    <article className="stack rules">
      <header className="page-head">
        <p className="eyebrow">Official league rules & championship ruling</p>
        <h1>JIMULATOR 2v2 Sim Golf League</h1>
        <p className="muted">8 golfers in 4 permanent two-person teams, competing across 5 events for the overall JIMULATOR League Championship. Each team schedules and plays its rounds separately, so all 8 golfers don't need to be on the simulator at the same time.</p>
      </header>
      <Section title="1. Official teams">
        <ul>
          {[...snap.teams].sort((a, b) => a.team_number - b.team_number).map((t) => {
            const p = (id: string) => snap.players.find((x) => x.id === id);
            const lbl = (id: string) => `${p(id)?.name ?? ''}${p(id)?.handicap_index != null ? ` (${p(id)!.handicap_index!.toFixed(1)})` : ''}`;
            return <li key={t.id}><strong>{t.name}:</strong> {lbl(t.player_a)} & {lbl(t.player_b)}</li>;
          })}
        </ul>
        <p>Teams remain together for all 5 events.</p>
        <p className="example"><strong>Handicap ruling:</strong> individual handicaps were used only to help create balanced teams. They are not used for scoring or handicap adjustments. All events are played using actual simulator scores (gross scoring).</p>
      </Section>
      <Section title="2. Entry fee & league pot">
        <ul>
          <li>Entry fee is {money(fee)} per golfer. All 8 golfers must pay the entry fee.</li>
          <li>Total expected league collection: {money(fee * 8)}.</li>
          <li>{snap.settings.payout_note}</li>
        </ul>
      </Section>
      <Section title="3. Official five events">
        {seasonEvents(snap).map((e) => (
          <div key={e.id} className="rule-event">
            <h3>Event {e.event_number} – {eventTitle(e)}</h3>
            <ul>{rulesFor(e.format, e.holes).map((r) => <li key={r}>{r}</li>)}</ul>
          </div>
        ))}
      </Section>
      <Section title="4. Season championship points">
        <table className="board compact">
          <thead><tr><th scope="col">Finish</th><th scope="col" className="num">Points</th></tr></thead>
          <tbody>{EVENT_POINTS.map((p, i) => <tr key={i}><td>{pos(i + 1)} place</td><td className="num led">{p}</td></tr>)}</tbody>
        </table>
        <ul>
          <li>All 5 events carry equal weight. Maximum possible season points: 50.</li>
          <li>Points are awarded to the team, not individual golfers.</li>
          <li>The team with the most accumulated points after all 5 events wins the championship.</li>
        </ul>
      </Section>
      <Section title="5. Playing schedule & rules">
        <ul>
          <li>Each team schedules and completes its event on a separate day.</li>
          <li>All teams play the same course and event format, with the same simulator settings and tee selections.</li>
          <li>Scores must be submitted after completing each event. No handicap adjustments are applied.</li>
          <li>Event results and season standings are tracked here in the JIMULATOR League Manager. Scores stay private until all four teams have played and official results are published.</li>
          <li>Any ties in event standings are resolved by the commissioner's tiebreaker ruling before points are awarded.</li>
        </ul>
      </Section>
      <Section title="6. Season tiebreakers">
        <ol>
          <li>Most event victories.</li>
          <li>Best combined finishing positions across all five events.</li>
          <li>Best result in Event 5 ({eventTitle(seasonEvents(snap).find((x) => x.event_number === 5) ?? seasonEvents(snap)[4])}).</li>
        </ol>
      </Section>
      <Section title="7. League championship">
        <p>After all five events are completed, the team with the highest accumulated championship points is crowned <strong>the JIMULATOR 2v2 Sim Golf League Champion!</strong></p>
      </Section>
      <p className="tagline">Five events. Four teams. Eight golfers. One championship.</p>
    </article>
  );
}

// ---------------------------------------------------------------------------
// Standings: team championship event by event, plus each golfer's individual results
// ---------------------------------------------------------------------------
export function Standings() {
  const { snap } = useApp();
  const events = seasonEvents(snap);
  const standings = seasonStandings(snap.teams, events, snap.results);
  const published = events.filter((e) => e.status === 'published');
  const result = (teamId: string, eventId: string) => snap.results.find((r) => r.team_id === teamId && r.event_id === eventId);

  return (
    <div className="stack">
      <header className="page-head">
        <p className="eyebrow">{published.length} of 5 events official</p>
        <h1>Standings</h1>
      </header>

      <Section title="Team championship" kicker={`${EVENT_POINTS.join(' / ')} points per event · max 50`}>
        <div className="table-wrap">
          <table className="board standings">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Team</th>
                {events.map((e) => (
                  <th key={e.id} scope="col" className="num" title={eventTitle(e)}>
                    <a href={`#/events/${e.event_number}`}>E{e.event_number}</a>
                  </th>
                ))}
                <th scope="col" className="num">Pts</th>
                <th scope="col" className="num" title="Event victories">Wins</th>
              </tr>
            </thead>
            <tbody>
              {standings.map((r) => (
                <tr key={r.team.id}>
                  <td className="rank">{r.tied ? 'T' : ''}{r.rank}</td>
                  <td>
                    {r.team.name}
                    <span className="team-players"><br />{teamPlayers(snap, r.team)}</span>
                    {r.decidedBy && <span className="note" title={`Tiebreaker: ${r.decidedBy}`}> tiebreak</span>}
                  </td>
                  {events.map((e) => {
                    const x = e.status === 'published' ? result(r.team.id, e.id) : undefined;
                    return (
                      <td key={e.id} className="num">
                        {x ? <>{x.points}<span className="cell-sub">{pos(x.position, x.tied)}</span></> : <span className="muted">—</span>}
                      </td>
                    );
                  })}
                  <td className="num led">{r.points}</td>
                  <td className="num">{r.wins}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="fine">
          Each cell shows the points and finishing place for that event. Season ties: most event victories, then best combined
          finishing positions, then best Event 5 result. Only official results count.
        </p>
      </Section>

      <ShowdownRecord />

      <GolferStandings />
    </div>
  );
}

function GolferStandings() {
  const { snap } = useApp();
  // Official events where each golfer plays their own ball.
  const individual = seasonEvents(snap).filter((e) => e.status === 'published' && !isTeamCard(e.format));
  const gross = (e: LeagueEvent, pid: string) => {
    const c = snap.cards.find((x) => x.event_id === e.id && x.player_id === pid);
    if (!c) return '—';
    return c.status === 'completed' ? String(total(c.hole_scores)) : c.status === 'dnf' ? 'DNF' : 'DNP';
  };
  const record = (e: LeagueEvent, pid: string) => {
    let w = 0, t = 0, l = 0, pts = 0;
    for (const m of matches(snap, e.id, e.holes)) {
      if (m.a !== pid && m.b !== pid) continue;
      const mine = m.a === pid ? m.points_a : m.points_b;
      pts += mine;
      if (mine === 1) w++;
      else if (mine === 0.5) t++;
      else l++;
    }
    return `${w}–${t}–${l} (${fmt(pts)})`;
  };
  const rows = [...snap.teams]
    .sort((a, b) => a.team_number - b.team_number)
    .flatMap((t) => [t.player_a, t.player_b].map((pid) => ({ pid, team: t })));

  return (
    <Section title="Golfers" kicker="Individual results from the official events">
      {!individual.length ? (
        <p className="muted">Each golfer's own scores appear here once an event where golfers play their own ball (like Event 3 stroke play or Event 4 best ball) is official.</p>
      ) : (
        <div className="table-wrap">
          <table className="board">
            <thead>
              <tr>
                <th scope="col">Golfer</th>
                <th scope="col" className="hide-sm">Team</th>
                {individual.map((e) => (
                  <th key={e.id} scope="col" className="num" title={eventTitle(e)}>
                    E{e.event_number} {e.format === 'match_play' ? 'W–T–L' : `gross (${e.holes})`}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ pid, team }) => (
                <tr key={pid}>
                  <td>{playerName(snap, pid)}</td>
                  <td className="muted hide-sm">{team.name}</td>
                  {individual.map((e) => <td key={e.id} className="num">{e.format === 'match_play' ? record(e, pid) : gross(e, pid)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="fine">Gross scores only; handicaps are never used for scoring. DNF = did not finish, DNP = did not play.</p>
    </Section>
  );
}

function ShowdownRecord() {
  const { snap } = useApp();
  const events = seasonEvents(snap);
  if (!snap.showdowns.some((d) => events.some((e) => e.id === d.event_id))) return null;
  const rec = showdownRecords(snap, events);
  const rows = [...snap.teams]
    .map((t) => ({ t, r: rec.get(t.id)! }))
    .sort((a, b) => b.r.won - a.r.won || a.r.lost - b.r.lost || b.r.halved - a.r.halved || a.t.team_number - b.t.team_number);
  return (
    <Section title="Showdown record" kicker="Head-to-head matchups · bragging rights only">
      <div className="table-wrap">
        <table className="board showdown-record">
          <thead>
            <tr><th scope="col">Team</th><th scope="col" className="num">Won</th><th scope="col" className="num">Lost</th><th scope="col" className="num">Draw</th></tr>
          </thead>
          <tbody>
            {rows.map(({ t, r }) => (
              <tr key={t.id}>
                <td>{t.name}<span className="team-players"><br />{teamPlayers(snap, t)}</span></td>
                <td className="num led">{r.won}</td>
                <td className="num">{r.lost}</td>
                <td className="num muted">{r.halved}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="fine">A showdown is won by the team with the better event score. Counts once both teams have played; it doesn't change championship points.</p>
    </Section>
  );
}
