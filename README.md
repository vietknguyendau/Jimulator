# JIMULATOR 2v2 Sim Golf League

League manager for the JIMULATOR 2v2 Sim Golf League: 8 golfers in 4 permanent two-person teams, 5 events, team championship points. Public schedule, event pages, official results, season standings, the league pot and the full rulebook, plus a commissioner office for running each event.

**Stack:** React + TypeScript (Vite) on **Vercel**, a **Neon** Postgres database added through Vercel, and code on **GitHub**. The website's own server (the `api/` folder, run by Vercel) is the only thing that talks to the database. It handles the commissioner's sign-in, keeps scores private until results are published, and lets only the commissioner change anything.

Until a database is connected, the app runs as a **demo league** in the browser. Demo commissioner login: `commish` / `jimulator`.

---

## How the rules are built in

| Rule | How the app handles it |
|---|---|
| 8 golfers, 4 permanent teams: Donnie & Viet, Austin & Mike, Walter & Rudy, Jim & Travis | Set up by `db/neon_setup.sql`. A golfer can be on one team only, and teams can't change once play starts. |
| Handicaps only balanced the teams; **gross scoring**, no adjustments | Handicaps are shown for reference only and never used in scoring. |
| Official five events: 1 · 18-hole 2-person scramble, 2 · 18-hole alternate shot, 3 · 9-hole individual stroke play (combined), 4 · 18-hole 2-person best ball, 5 · 9-hole scramble championship | Set up this way. The commissioner can edit any event: name, course, tees, par and simulator settings at any time; format and 9 or 18 holes until the event is locked. |
| Each team schedules and plays separately; same course, tees and simulator settings | Every team gets its own date and tee time per event. The commissioner locks the course and settings before the first team plays. |
| 9 or 18 holes per event | Scorecards show 9 or 18 holes to match the event (18 split front 9 / back 9). |
| Scramble / Alternate Shot: lowest team score | One team card per team. |
| Stroke Play: both golfers' gross added (Event 3: two 9-hole rounds, e.g. 42 + 45 = 87) | One card per golfer; both must finish. |
| Best Ball: lower gross on each hole, added up | One card per golfer; if a partner doesn't play, the other's ball counts. |
| Match Play (optional format the commissioner can pick): each golfer plays one golfer from each other team; win 1, tie ½, loss 0 | 12 matches, scored hole by hole from each golfer's own round. The commissioner sets who plays whom. |
| Showdowns: head-to-head matchups (e.g. Team 1 vs Team 2), bragging rights only | Jim sets them per event (League office → event → Showdowns; presets like 1 vs 2 · 3 vs 4). Shown as fighting-game style VS cards on the event and home pages, with live scores as each team's round is submitted, and a season Showdown record on Standings. No championship points. |
| Scores submitted after each event | The commissioner enters each team's scores and taps **Submit**. Scores stay private until all four teams have played and results are published, so later teams can't see the number to beat. |
| Event points: 10 / 7 / 5 / 3, to the team | Awarded when the commissioner publishes. |
| Event ties: agreed tiebreaker before points | The app flags any tie and the commissioner sets the finishing order before publishing. Results show "tie ruled". |
| Season: most points; ties → most event wins → best combined finishes → best Event 5 result | **Standings** page (and the home page). |
| $20 entry, $160 expected, payouts TBD | The commissioner ticks who has paid. The public sees only the pot total and the payout note. |

**Decisions you can change:** a team without a complete score in an event (for example, a no-show) finishes last and earns **0 points**. In match play, a golfer with no complete round loses all 3 matches by forfeit.

### Commissioner workflow (per event)
1. **Course & simulator:** course, tees, settings, and optional par by hole.
2. **Tee times:** a date and start time for each team.
3. **Match pairings** (Event 5 only): for each pair of teams, A vs A / B vs B or swapped.
4. **Lock setup** before the first team plays. This creates the scorecards.
5. **Scores:** after a team plays, enter its card(s), save, then **Submit** that team. **Reopen** fixes a mistake.
6. **Results & publish:** preview the finishing order. If teams are tied, choose their order and **Save ruling**, then **Publish**. **Unpublish to correct** takes results down again.

---

## Going live on Neon (about 10 minutes)

Nothing here uses Supabase. You can delete the old Supabase project whenever you like.

**1. Upload the code to GitHub.** Replace the repo's contents with this folder: `api`, `db`, `src`, `public`, `scripts`, `tests` and the files at the top level. Delete the old `supabase` folder from the repo.

**2. Add Neon to the Vercel project.** In Vercel, open the JIMULATOR project → **Storage** → **Create Database** → **Neon** → Continue. Pick the free plan and a region near Minneapolis (for example *US East*). When it asks which project to connect, pick JIMULATOR and leave every environment ticked. **Leave the "prefix" box empty.** This adds `DATABASE_URL` to the project for you, so there's nothing to copy or paste.

**3. Remove the old Supabase settings.** Vercel → project → **Settings → Environment Variables**: delete `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.

**4. Create the league in the database.** Vercel → **Storage** → your Neon database → **Open in Neon** → **SQL Editor**. Open `db/neon_setup.sql` from this folder, copy the **whole file**, paste it in, and click **Run**. That builds everything and adds the 8 golfers, 4 teams and 5 events. (To try the app with sample scores first, run `db/neon_setup_demo.sql` instead, but only in an empty database.)

**5. Create the first login.** Open the site → **Commissioner**. While the league has no logins, it shows **Create the commissioner login**: pick a username (for example `jim`) and a password of 8+ characters. Do this right away, because whoever opens that page first gets the first login. After that, the page only shows **Sign in**.

Then, in **League office → Logins**, you can add a login for anyone else (username + password), set a new password for someone who forgot theirs, or remove a login. Every login has full commissioner access. Each person can change their own password under **Your password**.

If you're ever locked out entirely, reset a password in the Neon SQL Editor:
```sql
update commissioners set password_hash = crypt('new-password-here', gen_salt('bf'))
where email = lower('jim');   -- the username (the column is called email for history's sake)
```

**Updates install themselves.** When new code changes the database (like 9-hole events), the site applies the change on its own the first time it runs. There's nothing to paste into Neon.

**6. Redeploy** if you connected Neon after the last deploy: Vercel → **Deployments** → the latest one → **⋯ → Redeploy**. The yellow "Demo league" banner should be gone.

If the site says *Couldn't reach the league database*, check that `DATABASE_URL` is listed under Settings → Environment Variables, then redeploy.

**Starting over:** in the Neon SQL Editor, run `drop schema public cascade; drop schema app_private cascade; create schema public;` and then step 4 and step 5 again. This deletes every score.

---

## Develop and test
```bash
npm install
npm run dev        # demo league at http://localhost:5173 (no server or database needed)
npm test           # 42 tests: rules worked by hand, commissioner workflows, and the real server + SQL run against PGlite (Postgres in WASM)
npm run build
npx tsx scripts/generate-sql.ts   # regenerate db/neon_setup.sql and db/neon_setup_demo.sql from db/migrations and src/data/demoSeed.ts
```

The database tests drive the real server code: sign-in, wrong-password lockout, sessions, password changes, privacy (scores and fees hidden from the public), and the commissioner actions. They also play every event format through the server and check that the database and the app engine produce the same finishing order and points, including ties, a no-show team and a swapped match pairing.

**Security notes:** passwords are stored as bcrypt hashes. Sessions are random tokens in an HttpOnly, Secure cookie, and only a hash of each token is stored. After 10 wrong passwords an email is locked out for 15 minutes. Changes only go through `/api/action`, which checks the session first and accepts JSON only. The database connection string never reaches the browser.

## Project layout
```
src/lib/league.ts   the rules: scoring per format, match play, finishing order, points, standings, pot
api/                Vercel functions: /api/league (read), /api/auth (sign in/out, password), /api/action (commissioner changes)
api/_lib/server.ts  the server logic, shared by the functions and the tests
db/migrations/      tables, rules and scoring in Postgres
db/neon_setup.sql   everything in one file to paste into Neon (generated)
src/data/           data layer (server or in-browser demo), the league + demo season
src/pages/          public pages (home, schedule, events, rules) and the commissioner office
tests/              rules, workflows and database tests
```
