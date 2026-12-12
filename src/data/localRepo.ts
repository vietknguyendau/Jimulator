// Demo/offline store: the same rules as the league database, kept in browser storage.
// Used when the league server isn't available (local dev, or no database connected yet), and by the tests.
import { defaultTitle, EVENT_FORMATS, eventOutcome, fullEventName, isTeamCard, liveShowdownScores } from '../lib/league';
import type { CardStatus, Snapshot } from '../lib/types';
import { checkCard, checkShowdowns, checkTime, checkTotal, type EventSetupPatch, type Repo } from './repo';

export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

export function memoryKV(): KV {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

export function browserKV(): KV {
  try {
    const t = '__jim_test';
    window.localStorage.setItem(t, '1');
    window.localStorage.removeItem(t);
    return window.localStorage;
  } catch {
    return memoryKV();
  }
}

export const DEMO_COMMISSIONER = { email: 'commish', password: 'jimulator' };

const STATE_KEY = 'jimulator.2v2.demo.state.v2';
const AUTH_KEY = 'jimulator.2v2.demo.auth.v1';

let counter = 0;
const uid = () =>
  globalThis.crypto?.randomUUID?.() ?? `id-${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const now = () => new Date().toISOString();
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

export class RuleError extends Error {}

export class LocalRepo implements Repo {
  readonly mode = 'demo' as const;
  constructor(private kv: KV, private seed: () => Snapshot) {}

  private read(): Snapshot {
    const raw = this.kv.getItem(STATE_KEY);
    if (raw) {
      try {
        const s = JSON.parse(raw) as Snapshot;
        s.showdowns ??= [];
        return s;
      } catch {
        /* reseed */
      }
    }
    const s = this.seed();
    this.write(s);
    return s;
  }
  private write(s: Snapshot) {
    this.kv.setItem(STATE_KEY, JSON.stringify(s));
  }
  private authed() {
    return this.kv.getItem(AUTH_KEY) === DEMO_COMMISSIONER.email;
  }
  private mutate(fn: (s: Snapshot) => void) {
    if (!this.authed()) throw new Error('Only the commissioner can do that.');
    const s = this.read();
    fn(s);
    s.paidCount = s.fees.filter((f) => f.paid).length;
    this.write(s);
  }
  private event(s: Snapshot, id: string) {
    const e = s.events.find((x) => x.id === id);
    if (!e) throw new Error('Event not found.');
    return e;
  }

  resetDemo() {
    this.kv.removeItem(STATE_KEY);
  }

  async load(): Promise<Snapshot> {
    const s = clone(this.read());
    s.showdownScores = liveShowdownScores(s);
    if (!this.authed()) {
      // Public view: scores and tie rulings stay private until results are published; fees are commissioner-only.
      const published = new Set(s.events.filter((e) => e.status === 'published').map((e) => e.id));
      s.cards = s.cards.filter((c) => published.has(c.event_id));
      s.tieOrders = s.tieOrders.filter((o) => published.has(o.event_id));
      s.fees = [];
    }
    return s;
  }
  async currentUser() {
    return this.authed() ? { email: DEMO_COMMISSIONER.email } : null;
  }
  async isCommissioner() {
    return this.authed();
  }
  async signIn(email: string, password: string) {
    if (email.trim().toLowerCase() !== DEMO_COMMISSIONER.email || password !== DEMO_COMMISSIONER.password) {
      throw new Error('Wrong username or password.');
    }
    this.kv.setItem(AUTH_KEY, DEMO_COMMISSIONER.email);
  }
  async signOut() {
    this.kv.removeItem(AUTH_KEY);
  }
  async changePassword(current: string, next: string) {
    if (!this.authed()) throw new Error('Sign in first.');
    if (current !== DEMO_COMMISSIONER.password) throw new Error('Your current password is wrong.');
    if (next.length < 8) throw new Error('Use at least 8 characters for the new password.');
    throw new Error("The demo password can't be changed. This works once the league is on its own database.");
  }

  async needsSetup() {
    return false;
  }
  async createFirstLogin() {
    throw new Error('The demo already has a login.');
  }
  async listLogins() {
    if (!this.authed()) throw new Error('Sign in first.');
    return [{ id: 'demo', username: DEMO_COMMISSIONER.email, created_at: now(), you: true }];
  }
  private demoOnly(): never {
    if (!this.authed()) throw new Error('Only the commissioner can do that.');
    throw new Error('Logins can be added once the league is on its own database. The demo has one login.');
  }
  async addLogin() {
    this.demoOnly();
  }
  async removeLogin() {
    this.demoOnly();
  }
  async resetLoginPassword() {
    this.demoOnly();
  }

  async updateSettings(patch: Parameters<Repo['updateSettings']>[0]) {
    this.mutate((s) => {
      if (patch.entry_fee != null && (!Number.isFinite(patch.entry_fee) || patch.entry_fee < 0)) throw new RuleError('Enter a valid entry fee.');
      Object.assign(s.settings, patch);
    });
  }

  async savePlayer(p: Parameters<Repo['savePlayer']>[0]) {
    this.mutate((s) => {
      if (!p.name.trim()) throw new RuleError('Enter a name.');
      const cur = s.players.find((x) => x.id === p.id);
      if (!cur) throw new Error('Golfer not found.');
      Object.assign(cur, { name: p.name.trim(), handicap_index: p.handicap_index });
    });
  }

  async saveTeam(t: Parameters<Repo['saveTeam']>[0]) {
    this.mutate((s) => {
      const cur = s.teams.find((x) => x.id === t.id);
      if (!cur) throw new Error('Team not found.');
      if (!t.name.trim()) throw new RuleError('Give the team a name.');
      if (t.player_a === t.player_b) throw new RuleError('A team needs two different golfers.');
      for (const pid of [t.player_a, t.player_b]) {
        const other = s.teams.find((x) => x.id !== t.id && (x.player_a === pid || x.player_b === pid));
        if (other) throw new RuleError(`A golfer can be on only one team (already on ${other.name}).`);
      }
      if ((t.player_a !== cur.player_a || t.player_b !== cur.player_b) && s.cards.some((c) => c.team_id === t.id)) {
        throw new RuleError('Teams stay together for all 5 events once play has started.');
      }
      Object.assign(cur, { name: t.name.trim(), player_a: t.player_a, player_b: t.player_b });
    });
  }

  async setFee(playerId: string, paid: boolean) {
    this.mutate((s) => {
      const f = s.fees.find((x) => x.player_id === playerId);
      if (f) Object.assign(f, { paid, paid_at: paid ? now() : null });
      else s.fees.push({ player_id: playerId, paid, paid_at: paid ? now() : null });
    });
  }

  async updateEvent(eventId: string, patch: EventSetupPatch) {
    this.mutate((s) => {
      const e = this.event(s, eventId);
      const fmtChange = patch.format != null && patch.format !== e.format;
      const holesChange = patch.holes != null && patch.holes !== e.holes;
      if (fmtChange || holesChange) {
        if (e.status !== 'draft') {
          throw new RuleError('The format and number of holes can only be changed before the event is locked. Unlock it first (only possible before any scores are entered).');
        }
        if (fmtChange && !EVENT_FORMATS.includes(patch.format!)) throw new RuleError('Choose a format.');
        if (holesChange && patch.holes !== 9 && patch.holes !== 18) throw new RuleError('An event is 9 or 18 holes.');
        if (!('name' in patch)) e.name = fullEventName(e.event_number, defaultTitle(patch.format ?? e.format, patch.holes ?? e.holes));
      }
      if (patch.name != null && !patch.name.trim()) throw new RuleError('Give the event a name.');
      Object.assign(e, patch);
    });
  }

  async scheduleRound(eventId: string, teamId: string, date: string | null, time: string | null) {
    this.mutate((s) => {
      const e = this.event(s, eventId);
      if (e.status === 'published') throw new RuleError('Results are published; this event can no longer be rescheduled.');
      checkTime(date, time);
      const r = s.rounds.find((x) => x.event_id === eventId && x.team_id === teamId);
      if (r) Object.assign(r, { play_date: date, start_time: time });
      else s.rounds.push({ event_id: eventId, team_id: teamId, play_date: date, start_time: time, status: 'scheduled', submitted_at: null });
    });
  }

  async setPairing(eventId: string, teamX: string, teamY: string, swap: boolean) {
    this.mutate((s) => {
      if (this.event(s, eventId).status !== 'draft') throw new RuleError('Unlock the event before changing the match pairings.');
      const p = s.pairings.find((x) => x.event_id === eventId && ((x.team_x === teamX && x.team_y === teamY) || (x.team_x === teamY && x.team_y === teamX)));
      if (p) p.swap = swap;
      else s.pairings.push({ event_id: eventId, team_x: teamX, team_y: teamY, swap });
    });
  }

  async lockEvent(eventId: string) {
    this.mutate((s) => {
      const e = this.event(s, eventId);
      if (e.status !== 'draft') throw new RuleError('This event is already locked.');
      if (!e.course_name.trim() || !e.tees.trim()) throw new RuleError('Choose the course and tees before locking.');
      if (s.teams.length !== 4) throw new RuleError('The league needs its 4 teams before an event can be locked.');
      for (const t of s.teams) {
        const slots = isTeamCard(e.format) ? [null] : [t.player_a, t.player_b];
        for (const pid of slots) {
          if (!s.cards.some((c) => c.event_id === eventId && c.team_id === t.id && c.player_id === pid)) {
            s.cards.push({ id: uid(), event_id: eventId, team_id: t.id, player_id: pid, hole_scores: Array(18).fill(null), status: 'pending', updated_at: now() });
          }
        }
        if (!s.rounds.some((r) => r.event_id === eventId && r.team_id === t.id)) {
          s.rounds.push({ event_id: eventId, team_id: t.id, play_date: null, start_time: null, status: 'scheduled', submitted_at: null });
        }
      }
      e.status = 'locked';
      e.locked_at = now();
    });
  }

  async unlockEvent(eventId: string) {
    this.mutate((s) => {
      const e = this.event(s, eventId);
      if (e.status !== 'locked') throw new RuleError('Only a locked event can be unlocked.');
      const mine = s.cards.filter((c) => c.event_id === eventId);
      if (mine.some((c) => c.status !== 'pending' || c.hole_scores.some((h) => h != null))) {
        throw new RuleError('Scores have been entered, so the setup stays locked.');
      }
      s.cards = s.cards.filter((c) => c.event_id !== eventId);
      for (const r of s.rounds.filter((x) => x.event_id === eventId)) Object.assign(r, { status: 'scheduled', submitted_at: null });
      e.status = 'draft';
      e.locked_at = null;
    });
  }

  async saveCard(cardId: string, holes: (number | null)[], status: CardStatus, grossTotal: number | null = null) {
    this.mutate((s) => {
      const c = s.cards.find((x) => x.id === cardId);
      if (!c) throw new Error('Scorecard not found.');
      const e = this.event(s, c.event_id);
      if (e.status === 'published') throw new RuleError('Results are published. Unpublish the event to correct a score.');
      if (s.rounds.find((r) => r.event_id === c.event_id && r.team_id === c.team_id)?.status === 'submitted') {
        throw new RuleError("This team's round is submitted. Reopen it to change a score.");
      }
      checkCard(holes, status, e.holes, grossTotal != null);
      checkTotal(grossTotal, holes, status, e.holes, e.format);
      Object.assign(c, { hole_scores: holes, gross_total: grossTotal, status, updated_at: now() });
    });
  }

  async submitRound(eventId: string, teamId: string) {
    this.mutate((s) => {
      if (this.event(s, eventId).status !== 'locked') throw new RuleError('Lock the event before submitting scores.');
      if (s.cards.some((c) => c.event_id === eventId && c.team_id === teamId && c.status === 'pending')) {
        throw new RuleError('Mark every scorecard completed, did not finish, or did not play before submitting.');
      }
      const r = s.rounds.find((x) => x.event_id === eventId && x.team_id === teamId)!;
      Object.assign(r, { status: 'submitted', submitted_at: now() });
    });
  }

  async reopenRound(eventId: string, teamId: string) {
    this.mutate((s) => {
      if (this.event(s, eventId).status === 'published') throw new RuleError("Unpublish the results before reopening a team's round.");
      const r = s.rounds.find((x) => x.event_id === eventId && x.team_id === teamId)!;
      Object.assign(r, { status: 'scheduled', submitted_at: null });
    });
  }

  async setShowdowns(eventId: string, pairs: { team_x: string; team_y: string }[]) {
    this.mutate((s) => {
      if (this.event(s, eventId).status === 'published') throw new RuleError('Results are published. Unpublish the event to change its showdowns.');
      checkShowdowns(pairs, s.teams.map((t) => t.id));
      s.showdowns = [...s.showdowns.filter((d) => d.event_id !== eventId), ...pairs.map((p) => ({ event_id: eventId, team_x: p.team_x, team_y: p.team_y }))];
    });
  }

  async setTieOrder(eventId: string, order: { team_id: string; tiebreak: number }[]) {
    this.mutate((s) => {
      if (this.event(s, eventId).status === 'published') throw new RuleError('Unpublish the event before changing a tiebreak ruling.');
      s.tieOrders = [...s.tieOrders.filter((o) => o.event_id !== eventId), ...order.map((o) => ({ event_id: eventId, ...o }))];
    });
  }

  async publishEvent(eventId: string) {
    this.mutate((s) => {
      const e = this.event(s, eventId);
      if (e.status !== 'locked') throw new RuleError('Only a locked event can be published.');
      const out = eventOutcome(s, e);
      if (out.blockers.length) throw new RuleError(out.blockers[0]);
      s.results = [...s.results.filter((r) => r.event_id !== eventId), ...out.results.map((r) => ({ event_id: eventId, ...r }))];
      e.status = 'published';
      e.published_at = now();
    });
  }

  async unpublishEvent(eventId: string) {
    this.mutate((s) => {
      const e = this.event(s, eventId);
      if (e.status !== 'published') throw new RuleError('This event is not published.');
      s.results = s.results.filter((r) => r.event_id !== eventId);
      e.status = 'locked';
      e.published_at = null;
    });
  }
}
