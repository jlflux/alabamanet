# alabamaNET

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

## Keeping it updated

`.github/workflows/update-data.yml` rebuilds the data three times a day (about 9 PM,
midnight and 8 AM Central) and commits it. Vercel then redeploys on its own. Scheduled
workflows only run on the repository's default branch. To refresh right away, run the
"Update ratings" workflow from the Actions tab.

## Layout

```
public/            the site (index, team, games, matchup, about) + data/*.json
scripts/build.mjs  scrape -> clean -> rate -> write JSON
scripts/lib/       dragonfly.mjs (download), external.mjs (MaxPreps / SI), names.mjs, ratings.mjs
data/external/     cached MaxPreps / SI.com finals
```
