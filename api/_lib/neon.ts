import { neon } from '@neondatabase/serverless';
import { makeServer, type Db } from './server.js';

/** The server, connected to Neon through the DATABASE_URL that the Vercel ↔ Neon integration sets. */
export function server() {
  const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
  if (!url) return null;
  const sql = neon(url);
  const db: Db = { query: (text, params = []) => sql.query(text, params) as never };
  return makeServer(db);
}

export const notConfigured = () =>
  new Response(JSON.stringify({ configured: false, error: 'The database is not connected. Add Neon to this Vercel project (see README).' }), {
    status: 503,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
