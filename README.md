# ANET Rankings (Alabama NET)

NET-style rankings for AHSAA (Alabama) high school basketball, boys and girls, in a plain
KenPom-style site. It has a statewide ranking with one-click filters for 6A, 5A, 4A, 3A, 2A,
1A, Private AA and Private A, and a page for every team with results, quadrant records and
predictions. There is also a daily games page with predictions and a matchup predictor.

The site is static (HTML, CSS and one JS file in `public/`), so it deploys to Vercel with
no build step. A Node script (`scripts/build.mjs`, no dependencies) scrapes the scores and
writes the ratings to `public/data/*.json`.

## How the ratings work

They follow the NCAA NET's two parts, adapted for high school (full write-up on the site's
About page):

- **Adjusted efficiency**: AdjO / AdjD / AdjEM, points per game against an average AHSAA team
  on a neutral floor. It is solved jointly for every team's offense and defense, adjusted for
  opponent and site, with home-court advantage estimated from the data. Each team is gently
  shrunk toward its classification's average. Margins are not capped.
- **Team Value Index**: results only. Each win or loss is scored against the share of AHSAA
  teams that would be expected to win that same game (same opponent, same site).
- **NET** = 50/50 blend of the two (z-scores). Quadrants use the NCAA cut lines scaled to the
  number of ranked AHSAA teams.

There is also a separate **straight RPI** page (`/rpi`): 25% winning percentage, 50%
opponents' winning percentage (leaving out games against the team), 25% opponents'
opponents' winning percentage. Every win counts the same and margins don't matter.

## Data sources

1. **DragonFly MAX**: the AHSAA's scheduling system. The public site
   (al-max.dragonflyathletics.com) reads JSON files from
   `maxinfosite-api-live.dragonflyathletics.com/files/states/AHSAA/schedules/<year>/<sport>/<isoWeek>`.
   Those files give every school with its class and area, every game (level, site, status) and
   the scores the schools entered.
2. **MaxPreps** and **SI.com** state scoreboards. They fill in scores DragonFly doesn't have and
   add games DragonFly is missing when both schools match by name. Parsed results are kept in
   `data/external/` so old dates aren't fetched again.

## Running it

Needs Node 20+.

```bash
npm run data           # fetch everything and rebuild public/data (about 1-2 minutes the first time)
npm run data:offline   # rebuild from cached downloads only
npm run dev            # preview at http://localhost:3000
```

Options for `node scripts/build.mjs`: `--offline`, `--no-external` (DragonFly only),
`--year 2026` (DragonFly labels a season by the year it starts; 2026 is 2026-27).

## Deploying to Vercel

Import the repo in Vercel and keep the defaults: `vercel.json` sets the output directory to
`public`, and there is no build command. URLs are clean (`/team?t=hoover&g=boys`).

## Admin: fixing classes, areas and scores

`/admin` is a password-protected page for correcting what DragonFly gets wrong:

- **Classes & Areas**: every school on a board by class and area. Drag a school to the right
  area (on a phone, tap it, then tap *Move here*), drop it on *Not ranked* to leave it out, or
  rename it with ✎. Applies to boys and girls.
- **Games**: pick a team and fix any game's score, give a result with no score (W/L), change
  the site, remove a game that wasn't a real varsity game, or add a game no source has.
- **Review**: games where MaxPreps / SI.com disagree with DragonFly (different winners first),
  with one-click "use the other score" or "DragonFly is right", plus past games with no score.
- **All edits**: everything you've changed, each with a delete button.

Edits are stored in `data/overrides.json` and applied on every rebuild, so a later scrape can't
undo them. Fixed scores show a `fixed` tag on team pages (hover to see what the source had).

Saving commits `data/overrides.json` to GitHub. That push starts the "Update ratings" workflow,
which rebuilds the ratings and commits the data, and Vercel redeploys. Allow about 3-5 minutes
from Save until the change is live. The admin page shows the rebuild's progress.

Set up once, in Vercel (Project → Settings → Environment Variables), then redeploy:

| Variable | Value |
| --- | --- |
| `ADMIN_PASSWORD` | the password for `/admin` |
| `GITHUB_TOKEN` | a fine-grained personal access token (github.com → Settings → Developer settings) limited to this repository, with **Contents: Read and write** and **Actions: Read and write** |
| `CRON_SECRET` | any long random string; lets schedulers call `/api/refresh` (see below) |
| `GITHUB_REPO` | optional, defaults to `jlflux/alabamanet` |
| `GITHUB_BRANCH` | optional, defaults to the repository's default branch |

The token has to be a personal token, not the workflow's own `GITHUB_TOKEN`: pushes made with
the workflow token don't start other workflows, so the ratings wouldn't rebuild.

The admin page also has a **Pull scores now** button, which starts the "Update ratings"
workflow right away (that is what Actions: Read and write is for).

Locally, `npm run dev` serves the admin page too (password `admin`, or set `ADMIN_PASSWORD`).
It writes `data/overrides.json` directly and rebuilds from the cache after each save.
"Pull scores now" downloads fresh scores.

## Keeping it updated

`.github/workflows/update-data.yml` pulls scores, rebuilds the ratings and commits the data.
Vercel then redeploys on its own (about a minute). It runs:

- after every admin save, and whenever someone presses **Pull scores now**;
- when `/api/refresh` is called with the `CRON_SECRET` (see below);
- on GitHub's own schedule, about 9 PM, midnight and 8 AM Central. GitHub often starts these
  hours late or skips them, so treat them as a backup only.

To pull on time, use `/api/refresh`:

- **Vercel Cron** (`vercel.json`) calls it once a day, around 10 PM Central. Vercel sends the
  `CRON_SECRET` automatically. The free plan allows one run a day, at a time within the hour.
- **More times, free:** make an account at cron-job.org and create a job for
  `https://<your-site>/api/refresh` with the header `Authorization: Bearer <CRON_SECRET>`
  (or add `?key=<CRON_SECRET>` to the URL instead), time zone America/Chicago, at for example
  9:30 PM, 10:30 PM, 12:15 AM and 8:15 AM. Anyone with the secret can only start a score
  pull, nothing else; if a pull is already running, the call does nothing.

You can also run the "Update ratings" workflow from the repo's Actions tab.

## Layout

```
public/            the site (index = NET, rpi, team, games, matchup, about, admin) + data/*.json
api/overrides.js   Vercel function behind the admin page (saves corrections to GitHub)
api/refresh.js     Vercel function for schedulers: starts a score pull
scripts/build.mjs  scrape -> clean -> apply corrections -> rate -> write JSON
scripts/lib/       dragonfly.mjs (download), external.mjs (MaxPreps / SI), names.mjs,
                   ratings.mjs, rpi.mjs, overrides.mjs (correction format and checks)
scripts/serve.mjs  local preview server, including the admin API
data/overrides.json  hand corrections (classes, areas, names, scores)
data/external/     cached MaxPreps / SI.com finals
```
