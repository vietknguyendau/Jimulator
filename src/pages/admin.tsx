import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../app';
import { fmt, money, PhaseBadge, playerName, pos, roundsFor, Section, teamById, teamName, teamPlayers } from '../components';
import { DEMO_COMMISSIONER } from '../data/localRepo';
import { eventPhase } from '../lib/eventPhase';
import { defaultTitle, totalOnlyAllowed, EVENT_FORMATS, EVENT_POINTS, eventOutcome, eventTitle, FORMAT_LABEL, fullEventName, isComplete, holesPlayed, isTeamCard, matchList, matches, potSummary, total } from '../lib/league';
import { formatSessionDate, formatStartTime, leagueInstant } from '../lib/time';
import type { Card, CardStatus, EventFormat, LeagueEvent, Player, SimSettings, Team } from '../lib/types';
import type { Login } from '../data/repo';

// ---------------------------------------------------------------------------
export function AdminHome() {
  const { commissioner } = useApp();
  return commissioner ? <LeagueOffice /> : <SignIn />;
}

function SignIn() {
  const { repo } = useApp();
  const demo = repo.mode === 'demo';
  const [setup, setSetup] = useState<boolean | null>(demo ? false : null);
  useEffect(() => {
    if (!demo) repo.needsSetup().then(setSetup, () => setSetup(false));
  }, [repo, demo]);
  if (setup === null) return <div className="boot"><p className="eyebrow">Checking…</p></div>;
  return setup ? <FirstLogin onDone={() => setSetup(false)} /> : <SignInForm />;
}

function SignInForm() {
  const { repo, act } = useApp();
  const demo = repo.mode === 'demo';
  const [username, setUsername] = useState(demo ? DEMO_COMMISSIONER.email : '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="stack narrow">
      <header className="page-head">
        <p className="eyebrow">Commissioner</p>
        <h1>Sign in</h1>
      </header>
      <form
        className="card form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          await act(() => repo.signIn(username, password), 'Signed in.');
          setBusy(false);
        }}
      >
        <label>Username<input autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} required /></label>
        <label>Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="fine">Only commissioners sign in. Golfers don't need an account.{demo && ` Demo login: ${DEMO_COMMISSIONER.email} / ${DEMO_COMMISSIONER.password}`}</p>
      </form>
    </div>
  );
}

/** Shown once, while the league has no logins at all: whoever opens it first creates the first commissioner login. */
function FirstLogin({ onDone }: { onDone: () => void }) {
  const { repo, act } = useApp();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = username.trim().length >= 3 && password.length >= 8 && password === again;
  return (
    <div className="stack narrow">
      <header className="page-head">
        <p className="eyebrow">First-time setup</p>
        <h1>Create the commissioner login</h1>
      </header>
      <form
        className="card form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          const ok = await act(() => repo.createFirstLogin(username, password), 'Login created. You are signed in.');
          setBusy(false);
          if (!ok) onDone();
        }}
      >
        <p>The league has no logins yet. Pick a username and password for the commissioner. You can add more logins in the League office afterwards.</p>
        <label>Username<input autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="e.g. jim" value={username} onChange={(e) => setUsername(e.target.value)} required /></label>
        <label>Password<input type="password" autoComplete="new-password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        <label>Password again<input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required /></label>
        {again !== '' && again !== password && <p className="fine">The passwords don't match.</p>}
        <button className="btn btn-primary" disabled={busy || !ready}>{busy ? 'Creating…' : 'Create login'}</button>
        <p className="fine">Usernames are 3–60 characters: letters, numbers, and . _ - @. Passwords need at least 8 characters.</p>
      </form>
    </div>
  );
}

function LeagueOffice() {
  const { snap, repo, act, email } = useApp();
  const events = snap.events.filter((e) => e.season_year === snap.settings.season_year).sort((a, b) => a.event_number - b.event_number);
  return (
    <div className="stack">
      <header className="page-head row">
        <div>
          <p className="eyebrow">Commissioner · {email}</p>
          <h1>League office</h1>
        </div>
        <button className="btn" onClick={() => act(() => repo.signOut(), 'Signed out. Saved scores stay saved.')}>Sign out</button>
      </header>

      <Section title="Events" kicker="Five events · tap one to edit it">
        <ul className="admin-events">
          {events.map((e) => {
            const played = snap.rounds.filter((r) => r.event_id === e.id && r.status === 'submitted').length;
            return (
              <li key={e.id}>
                <a href={`#/admin/events/${e.event_number}`}>
                  <span className="ev-num">{e.event_number}</span>
                  <span className="ev-body">
                    <strong>{eventTitle(e)}</strong>
                    <span className="muted small">{e.course_name || 'Course not set'} · {played} of 4 teams submitted</span>
                  </span>
                  <PhaseBadge phase={eventPhase(e, snap.rounds)} />
                </a>
              </li>
            );
          })}
        </ul>
      </Section>

      <Teams />
      <Golfers />
      <Fees />
      <Settings />
      {repo.mode === 'server' && <Logins />}
      {repo.mode === 'server' && <Password />}
      {repo.mode === 'demo' && (
        <Section title="Demo data">
          <button
            className="btn btn-danger"
            onClick={() => {
              if (confirm('Reset the demo league to its starting data?')) {
                (repo as unknown as { resetDemo(): void }).resetDemo();
                void act(async () => {}, 'Demo reset.');
              }
            }}
          >
            Reset demo league
          </button>
        </Section>
      )}
    </div>
  );
}

function Teams() {
  const { snap } = useApp();
  return (
    <Section title="Teams" kicker="4 permanent two-person teams">
      <div className="player-list">
        {[...snap.teams].sort((a, b) => a.team_number - b.team_number).map((t) => <TeamRow key={t.id} t={t} />)}
      </div>
      <p className="fine">Teams stay together for all 5 events; golfers can't be swapped once play has started. Golfer A and B decide the default match play pairings (A vs A, B vs B).</p>
    </Section>
  );
}

function TeamRow({ t }: { t: Team }) {
  const { snap, repo, act } = useApp();
  const [name, setName] = useState(t.name);
  const [a, setA] = useState(t.player_a);
  const [b, setB] = useState(t.player_b);
  useEffect(() => { setName(t.name); setA(t.player_a); setB(t.player_b); }, [t]);
  const dirty = name !== t.name || a !== t.player_a || b !== t.player_b;
  const started = snap.cards.some((c) => c.team_id === t.id);
  const opts = (p: Player) => <option key={p.id} value={p.id}>{p.name}</option>;
  return (
    <div className="team-row">
      <input aria-label={`Team ${t.team_number} name`} value={name} onChange={(e) => setName(e.target.value)} />
      <select aria-label={`${t.name} golfer A`} value={a} disabled={started} onChange={(e) => setA(e.target.value)}>{snap.players.map(opts)}</select>
      <select aria-label={`${t.name} golfer B`} value={b} disabled={started} onChange={(e) => setB(e.target.value)}>{snap.players.map(opts)}</select>
      <div className="row-actions">
        {dirty && <button className="btn btn-primary" onClick={() => act(() => repo.saveTeam({ id: t.id, name, player_a: a, player_b: b }), 'Team saved.')}>Save</button>}
      </div>
    </div>
  );
}

function Golfers() {
  const { snap } = useApp();
  return (
    <Section title="Golfers" kicker="8 golfers">
      <div className="player-list">{snap.players.map((p) => <GolferRow key={p.id} p={p} />)}</div>
      <p className="fine">Handicaps were used only to build balanced teams. They are never used for scoring.</p>
    </Section>
  );
}

function GolferRow({ p }: { p: Player }) {
  const { repo, act } = useApp();
  const [name, setName] = useState(p.name);
  const [idx, setIdx] = useState(p.handicap_index?.toString() ?? '');
  useEffect(() => { setName(p.name); setIdx(p.handicap_index?.toString() ?? ''); }, [p]);
  const dirty = name !== p.name || idx !== (p.handicap_index?.toString() ?? '');
  return (
    <div className="golfer-row">
      <input aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
      <input aria-label={`${p.name} handicap`} inputMode="decimal" placeholder="Hcp" value={idx} onChange={(e) => setIdx(e.target.value)} className="w-index" />
      <div className="row-actions">
        {dirty && (
          <button className="btn btn-primary" onClick={() => act(() => repo.savePlayer({ id: p.id, name, handicap_index: idx.trim() === '' ? null : Number(idx) }), 'Golfer saved.')}>
            Save
          </button>
        )}
      </div>
    </div>
  );
}

function Fees() {
  const { snap, repo, act } = useApp();
  const pot = potSummary(snap.settings.entry_fee, snap.players.length, snap.paidCount);
  return (
    <Section title="Entry fees" kicker={`${money(snap.settings.entry_fee)} per golfer · ${money(pot.collected)} of ${money(pot.expected)} collected`}>
      <ul className="fee-list">
        {snap.players.map((p) => {
          const f = snap.fees.find((x) => x.player_id === p.id);
          return (
            <li key={p.id}>
              <label className="radio">
                <input type="checkbox" checked={!!f?.paid} onChange={(e) => act(() => repo.setFee(p.id, e.target.checked), e.target.checked ? `${p.name} marked paid.` : `${p.name} marked unpaid.`)} />
                {p.name}
              </label>
              <span className="muted small">{f?.paid ? `Paid${f.paid_at ? ` ${new Date(f.paid_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Chicago' })}` : ''}` : 'Not paid'}</span>
            </li>
          );
        })}
      </ul>
      <p className="fine">The public sees only the pot total, not who has paid.</p>
    </Section>
  );
}

function Settings() {
  const { snap, repo, act } = useApp();
  const [name, setName] = useState(snap.settings.league_name);
  const [fee, setFee] = useState(String(snap.settings.entry_fee));
  const [note, setNote] = useState(snap.settings.payout_note);
  const dirty = name !== snap.settings.league_name || Number(fee) !== snap.settings.entry_fee || note !== snap.settings.payout_note;
  return (
    <Section title="League settings">
      <div className="form grid">
        <label className="span2">League name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>Entry fee ($)<input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} /></label>
        <label className="span2">Prize pot & payouts<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      </div>
      <button className="btn btn-primary" disabled={!dirty} onClick={() => act(() => repo.updateSettings({ league_name: name.trim(), entry_fee: Number(fee), payout_note: note.trim() }), 'Settings saved.')}>
        Save settings
      </button>
    </Section>
  );
}

function Logins() {
  const { repo, act } = useApp();
  const [logins, setLogins] = useState<Login[] | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [resetFor, setResetFor] = useState<string | null>(null);
  const [resetPw, setResetPw] = useState('');
  const refresh = () => repo.listLogins().then(setLogins, () => setLogins([]));
  useEffect(() => { void refresh(); }, [repo]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    const ok = await act(fn, msg);
    await refresh();
    return ok;
  };
  return (
    <Section title="Logins" kicker="Who can sign in to the League office">
      <ul className="login-list">
        {(logins ?? []).map((l) => (
          <li key={l.id}>
            <span><strong>{l.username}</strong>{l.you && <span className="muted small"> · you</span>}</span>
            <span className="row-actions">
              {resetFor === l.id ? (
                <>
                  <input type="password" aria-label={`New password for ${l.username}`} placeholder="New password (8+)" autoComplete="new-password" value={resetPw} onChange={(e) => setResetPw(e.target.value)} />
                  <button className="btn btn-primary" disabled={resetPw.length < 8} onClick={async () => { if (await run(() => repo.resetLoginPassword(l.id, resetPw), `New password set for ${l.username}.`)) { setResetFor(null); setResetPw(''); } }}>Save</button>
                  <button className="btn btn-quiet" onClick={() => { setResetFor(null); setResetPw(''); }}>Cancel</button>
                </>
              ) : (
                <>
                  {!l.you && <button className="btn btn-quiet" onClick={() => { setResetFor(l.id); setResetPw(''); }}>Set password</button>}
                  {!l.you && (
                    <button className="btn btn-quiet" onClick={() => { if (confirm(`Remove the login ${l.username}? They won't be able to sign in.`)) void run(() => repo.removeLogin(l.id), `${l.username} removed.`); }}>
                      Remove
                    </button>
                  )}
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
      <form
        className="form grid"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run(() => repo.addLogin(username, password), `Login ${username.trim().toLowerCase()} added.`)) { setUsername(''); setPassword(''); }
        }}
      >
        <label>New username<input autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="e.g. viet" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
        <label>Password<input type="password" autoComplete="new-password" placeholder="8+ characters" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <div className="span2"><button className="btn btn-primary" disabled={username.trim().length < 3 || password.length < 8}>Add login</button></div>
      </form>
      <p className="fine">Every login has full commissioner access. Share the username and password with that person directly. To change your own password, use the section below.</p>
    </Section>
  );
}

function Password() {
  const { repo, act } = useApp();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const mismatch = again !== '' && again !== next;
  return (
    <Section title="Your password" kicker="Changing it signs you out on every other device">
      <form
        className="form grid"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            await repo.changePassword(current, next);
            setCurrent(''); setNext(''); setAgain('');
          }, 'Password changed.');
        }}
      >
        <label className="span2">Current password<input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
        <label>New password<input type="password" autoComplete="new-password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} /></label>
        <label>New password again<input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
        {mismatch && <p className="fine span2">The new passwords don't match.</p>}
        <div className="span2">
          <button className="btn btn-primary" disabled={!current || next.length < 8 || next !== again}>Change password</button>
        </div>
      </form>
    </Section>
  );
}

// ---------------------------------------------------------------------------
export function AdminEvent({ n }: { n: number }) {
  const { snap, commissioner } = useApp();
  if (!commissioner) return <SignIn />;
  const e = snap.events.find((x) => x.season_year === snap.settings.season_year && x.event_number === n);
  if (!e) return <p>Event not found.</p>;
  const teams = [...snap.teams].sort((a, b) => a.team_number - b.team_number);
  return (
    <div className="stack">
      <header className="page-head">
        <p className="eyebrow"><a href="#/admin">League office</a> · Event {e.event_number} of 5</p>
        <h1>{eventTitle(e)}</h1>
        <div className="row gap">
          <PhaseBadge phase={eventPhase(e, snap.rounds)} />
          <a className="btn btn-quiet" href={`#/events/${e.event_number}`}>Public page</a>
        </div>
      </header>
      <Steps e={e} />
      <Setup e={e} />
      <TeeTimes e={e} />
      <ShowdownsEditor e={e} />
      {e.format === 'match_play' && <Pairings e={e} />}
      <LockStep e={e} />
      {e.status !== 'draft' && teams.map((t) => <TeamScores key={t.id} e={e} t={t} />)}
      {e.status !== 'draft' && <Finalize e={e} />}
    </div>
  );
}

function Steps({ e }: { e: LeagueEvent }) {
  const { snap } = useApp();
  const rounds = snap.rounds.filter((r) => r.event_id === e.id);
  const steps = [
    { label: 'Course', done: !!e.course_name && !!e.tees },
    { label: 'Tee times', done: rounds.length > 0 && rounds.every((r) => r.play_date) },
    { label: 'Lock', done: e.status !== 'draft' },
    { label: 'Scores', done: rounds.length > 0 && rounds.every((r) => r.status === 'submitted') },
    { label: 'Publish', done: e.status === 'published' },
  ];
  return (
    <ol className="steps">
      {steps.map((s, i) => <li key={s.label} className={s.done ? 'done' : ''}><span>{i + 1}</span>{s.label}</li>)}
    </ol>
  );
}

const SIM_FIELDS: { key: keyof SimSettings; label: string; placeholder: string }[] = [
  { key: 'green_speed', label: 'Green speed', placeholder: 'Stimp 11' },
  { key: 'fairway_firmness', label: 'Fairway firmness', placeholder: 'Medium' },
  { key: 'wind', label: 'Wind', placeholder: 'Calm' },
  { key: 'putting', label: 'Putting', placeholder: 'Full putting, no gimmes' },
  { key: 'mulligans', label: 'Mulligans', placeholder: 'None' },
];

function Setup({ e }: { e: LeagueEvent }) {
  const { snap, repo, act, toast } = useApp();
  const draft = e.status === 'draft';
  const played = snap.rounds.some((r) => r.event_id === e.id && r.status === 'submitted') || snap.cards.some((c) => c.event_id === e.id && c.status !== 'pending');
  const init = () => ({
    title: eventTitle(e),
    format: e.format,
    holes: e.holes,
    course_name: e.course_name, tees: e.tees,
    par: (e.par ?? Array(18).fill(null)).map((v) => (v == null ? '' : String(v))),
    sim: { ...e.sim_settings },
  });
  const [f, setF] = useState(init);
  useEffect(() => setF(init()), [e]); // eslint-disable-line react-hooks/exhaustive-deps
  const parNums = f.par.map((v) => (v.trim() === '' ? null : Number(v)));
  const base = init();
  const dirty = JSON.stringify({ ...f, title: f.title.trim(), course_name: f.course_name.trim(), tees: f.tees.trim() }) !== JSON.stringify(base);
  // Picking a new format or length suggests a matching title, unless the title was customised.
  const pick = (format: EventFormat, holes: 9 | 18) =>
    setF((cur) => ({ ...cur, format, holes, title: cur.title.trim() === defaultTitle(cur.format, cur.holes) || cur.title === base.title ? defaultTitle(format, holes) : cur.title }));
  const save = () => {
    const changed = f.format !== e.format || f.holes !== e.holes;
    if (changed && !confirm(`Change Event ${e.event_number} to ${f.holes}-hole ${FORMAT_LABEL[f.format]}? The rules and scorecards for this event will follow.`)) return;
    if (!f.title.trim()) return void toast('Give the event a name.', 'error');
    void act(
      () =>
        repo.updateEvent(e.id, {
          name: fullEventName(e.event_number, f.title.trim()),
          ...(f.format !== e.format ? { format: f.format } : {}),
          ...(f.holes !== e.holes ? { holes: f.holes } : {}),
          course_name: f.course_name.trim(), tees: f.tees.trim(),
          par: parNums.every((v) => v == null) ? null : parNums, sim_settings: f.sim,
        }),
      'Event saved.',
    );
  };
  return (
    <Section title="Format, course & simulator" kicker="Step 1 · same for every team">
      {!draft && played && (
        <p className="locked-note">Teams have already played this event. You can still edit the course, tees and settings, for example to fix a typo, but every team should have played the same setup.</p>
      )}
      <div className="form grid">
        <label className="span2">Event name<input value={f.title} onChange={(x) => setF({ ...f, title: x.target.value })} placeholder={defaultTitle(f.format, f.holes)} /></label>
        <label>Format
          <select value={f.format} disabled={!draft} onChange={(x) => pick(x.target.value as EventFormat, f.holes)}>
            {EVENT_FORMATS.map((k) => <option key={k} value={k}>{FORMAT_LABEL[k]}</option>)}
          </select>
        </label>
        <label>Holes
          <select value={f.holes} disabled={!draft} onChange={(x) => pick(f.format, Number(x.target.value) as 9 | 18)}>
            <option value={18}>18 holes</option>
            <option value={9}>9 holes</option>
          </select>
        </label>
        {!draft && <p className="fine span2">The format and number of holes can only change before the event is locked.</p>}
        <label className="span2">Course<input value={f.course_name} onChange={(x) => setF({ ...f, course_name: x.target.value })} placeholder="e.g. Pebble Beach Golf Links" /></label>
        <label>Tees<input value={f.tees} onChange={(x) => setF({ ...f, tees: x.target.value })} /></label>
        {SIM_FIELDS.map((s) => (
          <label key={s.key}>{s.label}
            <input value={f.sim[s.key]} placeholder={s.placeholder} onChange={(x) => setF({ ...f, sim: { ...f.sim, [s.key]: x.target.value } })} />
          </label>
        ))}
      </div>
      <fieldset className="par-row">
        <legend>Par by hole (optional, shown on scorecards){parNums.slice(0, f.holes).every((v) => v != null) ? ` · ${total(parNums.slice(0, f.holes))}` : ''}</legend>
        {f.par.slice(0, f.holes).map((v, i) => (
          <label key={i}>{i + 1}
            <input inputMode="numeric" aria-label={`Par hole ${i + 1}`} value={v}
              onChange={(x) => setF({ ...f, par: f.par.map((y, j) => (j === i ? x.target.value.replace(/\D/g, '').slice(0, 1) : y)) })} />
          </label>
        ))}
      </fieldset>
      <div className="row gap">
        <button className="btn btn-primary" disabled={!dirty} onClick={save}>Save event</button>
        {dirty && <button className="btn btn-quiet" onClick={() => setF(init())}>Undo changes</button>}
      </div>
    </Section>
  );
}

function ShowdownsEditor({ e }: { e: LeagueEvent }) {
  const { snap, repo, act } = useApp();
  const teams = [...snap.teams].sort((a, b) => a.team_number - b.team_number);
  const current = () => snap.showdowns.filter((d) => d.event_id === e.id).map((d) => ({ team_x: d.team_x, team_y: d.team_y }));
  const [pairs, setPairs] = useState(current);
  useEffect(() => setPairs(current()), [snap.showdowns, e.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = JSON.stringify(pairs) !== JSON.stringify(current());
  const published = e.status === 'published';
  const tn = (i: number) => teams[i]?.id;
  const presets: [number, number][][] = [[[0, 1], [2, 3]], [[0, 2], [1, 3]], [[0, 3], [1, 2]]];
  const used = (skip: number) => new Set(pairs.flatMap((p, i) => (i === skip ? [] : [p.team_x, p.team_y])));
  const free = teams.filter((t) => !used(-1).has(t.id));
  return (
    <Section title="Showdowns" kicker="Head-to-head matchups · bragging rights only · any time before results are published">
      {!published && (
        <div className="sd-presets">
          {presets.map((ps) => (
            <button key={ps.map((p) => p.join('')).join('-')} className="btn btn-quiet btn-sm" onClick={() => setPairs(ps.map(([a, b]) => ({ team_x: tn(a)!, team_y: tn(b)! })))}>
              {ps.map(([a, b]) => `${teams[a]?.team_number} vs ${teams[b]?.team_number}`).join(' · ')}
            </button>
          ))}
        </div>
      )}
      {pairs.length === 0 && <p className="muted">No showdowns for this event yet. Pick a preset above or add one.</p>}
      {pairs.map((p, i) => {
        const taken = used(i);
        const opts = (keep: string) => teams.filter((t) => t.id === keep || !taken.has(t.id)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>);
        return (
          <div key={i} className="sd-edit-row">
            <select aria-label={`Showdown ${i + 1} first team`} disabled={published} value={p.team_x} onChange={(x) => setPairs(pairs.map((q, j) => (j === i ? { ...q, team_x: x.target.value } : q)))}>{opts(p.team_x)}</select>
            <span className="sd-edit-vs">VS</span>
            <select aria-label={`Showdown ${i + 1} second team`} disabled={published} value={p.team_y} onChange={(x) => setPairs(pairs.map((q, j) => (j === i ? { ...q, team_y: x.target.value } : q)))}>{opts(p.team_y)}</select>
            {!published && <button className="btn btn-quiet btn-sm" onClick={() => setPairs(pairs.filter((_, j) => j !== i))}>Remove</button>}
          </div>
        );
      })}
      {!published && (
        <div className="row gap" style={{ marginTop: '0.75rem' }}>
          {free.length >= 2 && <button className="btn btn-quiet" onClick={() => setPairs([...pairs, { team_x: free[0].id, team_y: free[1].id }])}>Add showdown</button>}
          <button className="btn btn-primary" disabled={!dirty} onClick={() => act(() => repo.setShowdowns(e.id, pairs), pairs.length ? 'Showdowns saved.' : 'Showdowns cleared.')}>Save showdowns</button>
        </div>
      )}
      <p className="fine">Each team can be in one showdown per event. The better event score wins the showdown; it shows on the event page as soon as each team's round is submitted, and doesn't change championship points.</p>
    </Section>
  );
}

function TeeTimes({ e }: { e: LeagueEvent }) {
  const { snap } = useApp();
  return (
    <Section title="Tee times" kicker="Step 2 · each team plays separately · Central time">
      {[...snap.teams].sort((a, b) => a.team_number - b.team_number).map((t) => <TeeTimeRow key={t.id} e={e} t={t} />)}
      <p className="fine">Teams can be rescheduled any time before results are published.</p>
    </Section>
  );
}

function TeeTimeRow({ e, t }: { e: LeagueEvent; t: Team }) {
  const { snap, repo, act } = useApp();
  const r = snap.rounds.find((x) => x.event_id === e.id && x.team_id === t.id);
  const [date, setDate] = useState(r?.play_date ?? '');
  const [time, setTime] = useState(r?.start_time ?? '18:30');
  useEffect(() => { setDate(r?.play_date ?? ''); setTime(r?.start_time ?? '18:30'); }, [r?.play_date, r?.start_time]);
  const dirty = date !== (r?.play_date ?? '') || (date && time !== (r?.start_time ?? ''));
  const published = e.status === 'published';
  return (
    <div className="session-editor">
      <strong className="team-label">{t.name}<span className="team-players">{teamPlayers(snap, t)}</span></strong>
      <label>Date<input type="date" value={date} disabled={published} onChange={(x) => setDate(x.target.value)} /></label>
      <label>Start<input type="time" value={time} disabled={published} onChange={(x) => setTime(x.target.value)} /></label>
      {dirty && <button className="btn btn-primary" onClick={() => act(() => repo.scheduleRound(e.id, t.id, date || null, date ? time : null), `${t.name} scheduled.`)}>Save</button>}
      {r?.status === 'submitted' && <span className="badge badge-official">Submitted</span>}
    </div>
  );
}

function Pairings({ e }: { e: LeagueEvent }) {
  const { snap, repo, act } = useApp();
  const teams = [...snap.teams].sort((a, b) => a.team_number - b.team_number);
  const locked = e.status !== 'draft';
  const pairs: [Team, Team][] = [];
  for (let i = 0; i < teams.length; i++) for (let j = i + 1; j < teams.length; j++) pairs.push([teams[i], teams[j]]);
  const swapOf = (x: Team, y: Team) =>
    snap.pairings.find((p) => p.event_id === e.id && ((p.team_x === x.id && p.team_y === y.id) || (p.team_x === y.id && p.team_y === x.id)))?.swap ?? false;
  const p = (id: string) => playerName(snap, id);
  const count = new Map<string, number>();
  for (const m of matchList(snap.teams, snap.pairings, e.id)) for (const id of [m.a, m.b]) count.set(id, (count.get(id) ?? 0) + 1);
  return (
    <Section title="Match pairings" kicker="Match play · each golfer plays one golfer from each other team">
      {locked && <p className="locked-note">Locked with the event setup.</p>}
      <ul className="pair-list">
        {pairs.map(([x, y]) => {
          const swap = swapOf(x, y);
          return (
            <li key={`${x.id}-${y.id}`}>
              <span className="muted small">{x.name} vs {y.name}</span>
              <select
                aria-label={`${x.name} vs ${y.name} pairing`}
                disabled={locked}
                value={swap ? 'swap' : 'same'}
                onChange={(ev) => act(() => repo.setPairing(e.id, x.id, y.id, ev.target.value === 'swap'), 'Pairing saved.')}
              >
                <option value="same">{p(x.player_a)} vs {p(y.player_a)} · {p(x.player_b)} vs {p(y.player_b)}</option>
                <option value="swap">{p(x.player_a)} vs {p(y.player_b)} · {p(x.player_b)} vs {p(y.player_a)}</option>
              </select>
            </li>
          );
        })}
      </ul>
      <p className="fine">12 matches, 3 per golfer ({[...count.values()].every((c) => c === 3) ? 'every golfer has 3' : 'check the pairings'}). Matches are scored hole by hole from each golfer's own 18-hole round.</p>
    </Section>
  );
}

function LockStep({ e }: { e: LeagueEvent }) {
  const { snap, repo, act } = useApp();
  const rounds = roundsFor(snap, e.id);
  const first = rounds.find((r) => r.play_date);
  const start = first?.play_date ? leagueInstant(first.play_date, first.start_time ?? '00:00') : null;
  const late = e.status === 'draft' && start != null && Date.now() >= start.getTime();
  const problems = [
    ...(!e.course_name.trim() ? ['Choose the course.'] : []),
    ...(!e.tees.trim() ? ['Choose the tees.'] : []),
  ];
  const touched = snap.cards.some((c) => c.event_id === e.id && (c.status !== 'pending' || c.hole_scores.some((h) => h != null)));
  return (
    <Section title={e.status === 'draft' ? 'Lock the setup' : 'Setup locked'} kicker="Step 3 · before the first team plays">
      {e.status === 'draft' ? (
        <>
          {first?.play_date && (
            <p className={late ? 'warn' : 'muted'}>
              {late ? 'The first team has already started. ' : ''}Lock before {teamName(snap, first.team_id)} tees off: {formatSessionDate(first.play_date)}{first.start_time ? ` at ${formatStartTime(first.start_time)}` : ''} Central. Scores can't be entered until the event is locked.
            </p>
          )}
          {problems.length > 0 && <ul className="problems">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <button
            className="btn btn-primary"
            disabled={problems.length > 0}
            onClick={() => {
              if (confirm("Lock the event and create the scorecards? The format and number of holes can't change after this.")) void act(() => repo.lockEvent(e.id), 'Event locked. Scorecards are ready.');
            }}
          >
            Lock setup
          </button>
        </>
      ) : (
        <p className="fine">
          Locked {e.locked_at ? new Date(e.locked_at).toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'medium', timeStyle: 'short' }) : ''} Central.
          {e.status === 'locked' && !touched && <> <button className="btn btn-quiet btn-sm" onClick={() => act(() => repo.unlockEvent(e.id), 'Event unlocked.')}>Unlock</button></>}
        </p>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Scorecards
// ---------------------------------------------------------------------------
type Draft = { holes: (number | null)[]; status: CardStatus; dirty: boolean; mode: 'holes' | 'total'; total: string };

function TeamScores({ e, t }: { e: LeagueEvent; t: Team }) {
  const { snap, repo, act, toast } = useApp();
  const cards = useMemo(
    () => snap.cards.filter((c) => c.event_id === e.id && c.team_id === t.id).sort((a, b) => (a.player_id === t.player_a ? -1 : b.player_id === t.player_a ? 1 : 0)),
    [snap, e.id, t],
  );
  const round = snap.rounds.find((r) => r.event_id === e.id && r.team_id === t.id);
  const allowTotal = totalOnlyAllowed(e.format);
  const fromServer = () =>
    Object.fromEntries(
      cards.map((c) => [
        c.id,
        { holes: c.hole_scores, status: c.status, dirty: false, mode: c.gross_total != null ? 'total' : 'holes', total: c.gross_total != null ? String(c.gross_total) : '' } as Draft,
      ]),
    );
  const [drafts, setDrafts] = useState<Record<string, Draft>>(fromServer);
  useEffect(() => {
    setDrafts((cur) => {
      const fresh = fromServer();
      for (const k of Object.keys(fresh)) if (cur[k]?.dirty) fresh[k] = cur[k];
      return fresh;
    });
  }, [snap]); // eslint-disable-line react-hooks/exhaustive-deps

  const submitted = round?.status === 'submitted';
  const editable = e.status === 'locked' && !submitted;
  const dirtyIds = Object.keys(drafts).filter((k) => drafts[k].dirty);
  const label = (c: Card) => (c.player_id ? playerName(snap, c.player_id) : `${t.name} (team card)`);

  const setHole = (id: string, i: number, v: string) =>
    setDrafts((cur) => {
      const d = cur[id];
      const holes = [...d.holes];
      const n = v.trim() === '' ? null : Number(v);
      holes[i] = n != null && Number.isFinite(n) ? Math.trunc(n) : null;
      let status = d.status;
      const played = holesPlayed(holes);
      const full = isComplete(holes, e.holes);
      if (full && (status === 'pending' || status === 'dnf')) status = 'completed';
      if (!full && status === 'completed') status = 'pending';
      if (played > 0 && status === 'dna') status = 'pending';
      return { ...cur, [id]: { ...d, holes, status, dirty: true } };
    });
  const setTotal = (id: string, v: string) =>
    setDrafts((cur) => {
      const d = cur[id];
      const clean = v.replace(/\D/g, '').slice(0, 3);
      const status: CardStatus = clean ? 'completed' : d.status === 'completed' ? 'pending' : d.status;
      return { ...cur, [id]: { ...d, total: clean, status, dirty: true } };
    });
  const setMode = (id: string, mode: Draft['mode']) => {
    const d0 = drafts[id];
    if (!d0 || d0.mode === mode) return;
    if (mode === 'total' && holesPlayed(d0.holes) > 0 && !confirm('Switch to a total only? The hole-by-hole scores for this card will be cleared.')) return;
    setDrafts((cur) => {
      const d = cur[id];
      const status: CardStatus = d.status === 'completed' ? 'pending' : d.status;
      return { ...cur, [id]: { ...d, mode, holes: Array(18).fill(null), total: '', status, dirty: true } };
    });
  };
  const setStatus = (id: string, status: CardStatus) =>
    setDrafts((cur) => ({
      ...cur,
      [id]: { ...cur[id], status, holes: status === 'dna' ? Array(18).fill(null) : cur[id].holes, total: status === 'dna' ? '' : cur[id].total, mode: status === 'dna' ? 'holes' : cur[id].mode, dirty: true },
    }));

  const saveAll = async () => {
    let ok = true;
    for (const id of dirtyIds) {
      const d = drafts[id];
      try {
        const useTotal = d.mode === 'total' && d.status === 'completed';
        if (d.mode === 'total' && d.status === 'completed' && !d.total) throw new Error('Enter the gross total.');
        await repo.saveCard(id, useTotal ? Array(18).fill(null) : d.holes, d.status, useTotal ? Number(d.total) : null);
        setDrafts((cur) => ({ ...cur, [id]: { ...cur[id], dirty: false } }));
      } catch (err) {
        ok = false;
        toast(`${label(cards.find((c) => c.id === id)!)}: ${(err as Error).message}`, 'error');
      }
    }
    if (dirtyIds.length) await act(async () => {}, ok ? `${t.name} scores saved.` : undefined);
    return ok;
  };

  return (
    <Section
      title={`${t.name} scores`}
      kicker={`Step 4 · ${teamPlayers(snap, t)} · ${round?.play_date ? formatSessionDate(round.play_date) : 'not scheduled'} · private until published`}
      actions={submitted ? <span className="badge badge-official">Submitted</span> : undefined}
    >
      {cards.map((c) => {
        const d = drafts[c.id];
        if (!d) return null;
        const out = d.holes.slice(0, 9);
        const inn = d.holes.slice(9);
        const sub = (h: (number | null)[]) => (holesPlayed(h) ? total(h) : '—');
        return (
          <div key={c.id} className={`card18 ${d.dirty ? 'unsaved' : ''}`}>
            <div className="card18-head">
              <strong>{label(c)}</strong>
              {d.mode === 'holes' ? (
                <span className="muted small">{e.holes === 18 && <>Out {sub(out)} · In {sub(inn)} · </>}<span className="led">Total {holesPlayed(d.holes) ? total(d.holes) : '—'}</span>{e.holes === 9 && ' · 9 holes'}</span>
              ) : (
                <span className="muted small">{e.holes}-hole total only</span>
              )}
              {allowTotal && editable && d.status !== 'dna' && (
                <span className="seg" role="group" aria-label={`${label(c)} entry`}>
                  <button type="button" className={d.mode === 'holes' ? 'on' : ''} aria-pressed={d.mode === 'holes'} onClick={() => setMode(c.id, 'holes')}>Hole by hole</button>
                  <button type="button" className={d.mode === 'total' ? 'on' : ''} aria-pressed={d.mode === 'total'} onClick={() => setMode(c.id, 'total')}>Total only</button>
                </span>
              )}
              <select aria-label={`${label(c)} status`} disabled={!editable} value={d.status} onChange={(x) => setStatus(c.id, x.target.value as CardStatus)}>
                <option value="pending">In progress</option>
                <option value="completed" disabled={d.mode === 'holes' ? !isComplete(d.holes, e.holes) : !d.total}>Completed</option>
                <option value="dnf">Did not finish</option>
                <option value="dna">Did not play</option>
              </select>
            </div>
            {d.mode === 'total' && d.status !== 'dna' && (
              <label className="total-entry">
                Gross total
                <input
                  className="hole"
                  inputMode="numeric"
                  aria-label={`${label(c)} gross total`}
                  disabled={!editable}
                  value={d.total}
                  placeholder={String(e.holes * 4)}
                  onChange={(x) => setTotal(c.id, x.target.value)}
                />
              </label>
            )}
            {d.mode === 'holes' && (e.holes === 9 ? [0] : [0, 9]).map((startHole) => (
              <div key={startHole} className="holes9">
                {d.holes.slice(startHole, startHole + 9).map((h, k) => {
                  const i = startHole + k;
                  return (
                    <label key={i}>
                      <span>{i + 1}{e.par?.[i] ? <em> p{e.par[i]}</em> : null}</span>
                      <input
                        className="hole"
                        inputMode="numeric"
                        aria-label={`${label(c)} hole ${i + 1}`}
                        disabled={!editable || d.status === 'dna'}
                        value={h ?? ''}
                        onChange={(x) => setHole(c.id, i, x.target.value)}
                      />
                    </label>
                  );
                })}
              </div>
            ))}
          </div>
        );
      })}
      <div className="row gap">
        {editable && (
          <>
            <button className="btn btn-primary" disabled={!dirtyIds.length} onClick={saveAll}>
              {dirtyIds.length ? `Save scores (${dirtyIds.length})` : 'All scores saved'}
            </button>
            <button
              className="btn"
              onClick={async () => {
                if (!(await saveAll())) return;
                await act(() => repo.submitRound(e.id, t.id), `${t.name} submitted.`);
              }}
            >
              Submit {t.name}
            </button>
          </>
        )}
        {submitted && e.status === 'locked' && (
          <button className="btn btn-quiet" onClick={() => act(() => repo.reopenRound(e.id, t.id), `${t.name} reopened.`)}>Reopen {t.name}</button>
        )}
      </div>
      <p className="fine">Gross scores, no handicaps. Scores save to the league and stay private until every team has played and results are published.</p>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Results, ties and publishing
// ---------------------------------------------------------------------------
function Finalize({ e }: { e: LeagueEvent }) {
  const { snap, repo, act } = useApp();
  const out = eventOutcome(snap, e);
  const match = e.format === 'match_play';
  const [orders, setOrders] = useState<Record<string, number>>({});
  useEffect(() => {
    setOrders(Object.fromEntries(snap.tieOrders.filter((o) => o.event_id === e.id).map((o) => [o.team_id, o.tiebreak])));
  }, [snap, e.id]);
  const ord = (n: number) => ['1st', '2nd', '3rd', '4th'][n - 1];
  const saveRuling = () => {
    const order = Object.entries(orders).map(([team_id, tiebreak]) => ({ team_id, tiebreak }));
    return act(() => repo.setTieOrder(e.id, order), 'Tiebreak ruling saved.');
  };
  const rulingDirty = out.ties.some((t) =>
    t.team_ids.some((id) => (snap.tieOrders.find((o) => o.event_id === e.id && o.team_id === id)?.tiebreak ?? null) !== (orders[id] ?? null)),
  );
  return (
    <Section title={e.status === 'published' ? 'Official results' : 'Results & publish'} kicker={`Step 5 · ${match ? 'team match points, most wins' : 'gross, lowest wins'}`}>
      <div className="table-wrap">
        <table className="board">
          <thead>
            <tr><th scope="col">Pos</th><th scope="col">Team</th><th scope="col" className="num">{match ? 'Match pts' : 'Score'}</th><th scope="col" className="num">Pts</th></tr>
          </thead>
          <tbody>
            {out.results.map((r) => (
              <tr key={r.team_id} className={r.completed ? '' : 'dim'}>
                <td className="rank">{pos(r.position, r.tied && !out.ties.find((t) => t.team_ids.includes(r.team_id))?.ruled)}</td>
                <td>{teamName(snap, r.team_id)}{r.tied && <span className="note"> tied</span>}</td>
                <td className="num">{r.completed ? fmt(r.score) : out.scores.find((s) => s.team_id === r.team_id)?.resolved ? 'No score' : '…'}</td>
                <td className="num led">{out.blockers.length ? '—' : r.points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {match && <MatchPreview e={e} />}

      {out.ties.length > 0 && e.status !== 'published' && (
        <div className="tie-box">
          <p className="eyebrow">Tiebreak ruling</p>
          {out.ties.map((t) => (
            <div key={t.team_ids.join()} className="tie-group">
              <p>
                {t.team_ids.map((id) => teamName(snap, id)).join(' and ')} are {t.places.length === out.results.length ? 'level' : `tied for ${t.places.map(ord).join('–')}`}
                {out.scores.find((s) => s.team_id === t.team_ids[0])?.score == null ? ' (no complete score)' : ''}. Set their finishing order:
              </p>
              {t.team_ids.map((id) => (
                <label key={id} className="tie-pick">
                  {teamName(snap, id)}
                  <select
                    aria-label={`${teamName(snap, id)} tiebreak place`}
                    value={orders[id] ?? ''}
                    onChange={(x) => setOrders((cur) => ({ ...cur, [id]: Number(x.target.value) }))}
                  >
                    <option value="">Choose…</option>
                    {t.places.map((p, i) => <option key={p} value={i + 1}>{ord(p)}</option>)}
                  </select>
                </label>
              ))}
            </div>
          ))}
          <button className="btn" disabled={!rulingDirty} onClick={saveRuling}>Save ruling</button>
        </div>
      )}

      {e.status === 'locked' && (
        <>
          {out.blockers.length > 0 && <ul className="problems">{out.blockers.map((b) => <li key={b}>{b}</li>)}</ul>}
          <button
            className="btn btn-primary"
            disabled={out.blockers.length > 0}
            onClick={() => {
              if (confirm('Publish official results? Scores become public and points go into the standings.')) void act(() => repo.publishEvent(e.id), 'Official results published.');
            }}
          >
            Publish official results
          </button>
        </>
      )}
      {e.status === 'published' && (
        <button
          className="btn btn-quiet"
          onClick={() => {
            if (confirm('Take these results down to correct them? Scores go private again until you republish.')) void act(() => repo.unpublishEvent(e.id), 'Results unpublished.');
          }}
        >
          Unpublish to correct
        </button>
      )}
      <p className="fine">Points: {EVENT_POINTS.join(' / ')} for 1st–4th. A team without a complete score finishes last and earns no points.</p>
    </Section>
  );
}

function MatchPreview({ e }: { e: LeagueEvent }) {
  const { snap } = useApp();
  const ms = matches(snap, e.id, e.holes);
  return (
    <ul className="match-list">
      {ms.map((m, i) => {
        const ca = snap.cards.find((c) => c.event_id === e.id && c.player_id === m.a);
        const cb = snap.cards.find((c) => c.event_id === e.id && c.player_id === m.b);
        const pending = ca?.status === 'pending' || cb?.status === 'pending';
        const verdict = pending
          ? 'Waiting on scores'
          : m.result === 'no_result' ? 'No result' : !m.winner ? 'Halved' : `${playerName(snap, m.winner)} ${m.forfeit ? 'by forfeit' : `${Math.abs(m.margin)} up`}`;
        return (
          <li key={i}>
            <span className="muted small">{teamById(snap, m.team_a)?.name} vs {teamById(snap, m.team_b)?.name}</span>
            <strong>{playerName(snap, m.a)} vs {playerName(snap, m.b)}</strong>
            <span className="led">{verdict}</span>
          </li>
        );
      })}
    </ul>
  );
}
