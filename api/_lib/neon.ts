import { neon } from '@neondatabase/serverless';
import { makeServer, upgrade, type Db } from './server.js';

let ready: Promise<unknown> | null = null;

/** The server, connected to Neon through the DATABASE_URL that the Vercel ↔ Neon integration sets. */
export function server() {
  const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
  if (!url) return null;
  const sql = neon(url);
  const db: Db = { query: (text, params = []) => sql.query(text, params) as never };
  // Once per server instance: apply any database upgrades that shipped with this deploy.
  ready ??= upgrade(db).catch((e) => {
    ready = null;
    throw e;
  });
  const s = makeServer(db);
  const wrap = (fn: (req: Request) => Promise<Response>) => async (req: Request) => {
    try {
      await ready;
    } catch (e) {
      console.error('database upgrade failed', e);
      return new Response(JSON.stringify({ error: 'The database is being updated. Try again in a moment.' }), {
        status: 503, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      });
    }
    return fn(req);
  };
  return { league: wrap(s.league), auth: wrap(s.auth), action: wrap(s.action) };
}

export const notConfigured = () =>
  new Response(JSON.stringify({ configured: false, error: 'The database is not connected. Add Neon to this Vercel project (see README).' }), {
    status: 503,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
