import { ApiRepo } from './apiRepo';
import { buildDemoSnapshot } from './demoSeed';
import { browserKV, LocalRepo } from './localRepo';
import type { Repo } from './repo';

/**
 * The league's server when it's deployed with a database; otherwise the in-browser demo.
 * "No server" means /api isn't there (local `npm run dev`) or the database isn't connected yet.
 */
export async function createRepo(): Promise<Repo> {
  try {
    const res = await fetch('/api/auth', { credentials: 'same-origin' });
    const type = res.headers.get('content-type') ?? '';
    if (type.includes('application/json')) {
      const body = (await res.json()) as { configured?: boolean };
      if (res.ok || body.configured !== false) return new ApiRepo();
    }
  } catch {
    /* no server */
  }
  const seed = await buildDemoSnapshot();
  return new LocalRepo(browserKV(), () => seed);
}
