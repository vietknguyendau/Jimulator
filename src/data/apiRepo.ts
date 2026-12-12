// Talks to the league's server (the Vercel functions in /api, backed by Neon).
import type { CardStatus, Snapshot } from '../lib/types';
import { checkCard, checkTime, type EventSetupPatch, type Login, type Repo } from './repo';

async function call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? 'GET',
    credentials: 'same-origin',
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status}).`);
  return data as T;
}

export class ApiRepo implements Repo {
  readonly mode = 'server' as const;

  async load(): Promise<Snapshot> {
    const r = await call<{ snapshot: Snapshot; commissioner: string | null }>('/api/league');
    return r.snapshot;
  }
  async currentUser() {
    const r = await call<{ email: string | null }>('/api/auth');
    return r.email ? { email: r.email } : null;
  }
  async isCommissioner() {
    return (await this.currentUser()) != null;
  }
  async signIn(username: string, password: string) {
    await call('/api/auth', { method: 'POST', body: { op: 'signin', username, password } });
  }
  async needsSetup() {
    return (await call<{ setup?: boolean }>('/api/auth')).setup === true;
  }
  async createFirstLogin(username: string, password: string) {
    await call('/api/auth', { method: 'POST', body: { op: 'setup', username, password } });
  }
  async listLogins() {
    return (await call<{ logins?: Login[] }>('/api/auth')).logins ?? [];
  }
  addLogin = (username: string, password: string) => this.act('addLogin', { username, password });
  removeLogin = (id: string) => this.act('removeLogin', { id });
  resetLoginPassword = (id: string, password: string) => this.act('resetLoginPassword', { id, password });
  async signOut() {
    await call('/api/auth', { method: 'POST', body: { op: 'signout' } });
  }
  async changePassword(current: string, next: string) {
    await call('/api/auth', { method: 'POST', body: { op: 'password', current, next } });
  }

  private act(action: string, args: Record<string, unknown>) {
    return call('/api/action', { method: 'POST', body: { action, args } }).then(() => undefined);
  }

  updateSettings = (patch: Parameters<Repo['updateSettings']>[0]) => this.act('updateSettings', patch);
  savePlayer = (p: Parameters<Repo['savePlayer']>[0]) => this.act('savePlayer', p);
  saveTeam = (t: Parameters<Repo['saveTeam']>[0]) => this.act('saveTeam', t);
  setFee = (player_id: string, paid: boolean) => this.act('setFee', { player_id, paid });
  updateEvent = (event_id: string, patch: EventSetupPatch) => this.act('updateEvent', { event_id, patch });
  scheduleRound = async (event_id: string, team_id: string, date: string | null, time: string | null) => {
    checkTime(date, time);
    return this.act('scheduleRound', { event_id, team_id, date, time });
  };
  setPairing = (event_id: string, team_x: string, team_y: string, swap: boolean) => this.act('setPairing', { event_id, team_x, team_y, swap });
  lockEvent = (event_id: string) => this.act('lockEvent', { event_id });
  unlockEvent = (event_id: string) => this.act('unlockEvent', { event_id });
  saveCard = async (card_id: string, holes: (number | null)[], status: CardStatus, grossTotal: number | null = null) => {
    checkCard(holes, status, undefined, grossTotal != null);
    return this.act('saveCard', { card_id, holes, status, gross_total: grossTotal });
  };
  submitRound = (event_id: string, team_id: string) => this.act('submitRound', { event_id, team_id });
  reopenRound = (event_id: string, team_id: string) => this.act('reopenRound', { event_id, team_id });
  setShowdowns = (event_id: string, pairs: { team_x: string; team_y: string }[]) => this.act('setShowdowns', { event_id, pairs });
  setTieOrder = (event_id: string, order: { team_id: string; tiebreak: number }[]) => this.act('setTieOrder', { event_id, order });
  publishEvent = (event_id: string) => this.act('publishEvent', { event_id });
  unpublishEvent = (event_id: string) => this.act('unpublishEvent', { event_id });
}
