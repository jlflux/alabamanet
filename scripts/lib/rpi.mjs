// Straight RPI (Ratings Percentage Index), the classic formula:
//   RPI = 0.25 * WP + 0.50 * OWP + 0.25 * OOWP
// WP   = the team's winning percentage. Every win counts the same: no home/road weighting, no margin.
// OWP  = average of each opponent's winning percentage, leaving out games against this team.
//        An opponent played twice counts twice.
// OOWP = average of each opponent's OWP (again once per game played).
// An opponent with no other games has no OWP contribution and is skipped.
//
// results: [{ a, b, winA }] (one entry per decided game, forfeits included)
// returns Map(teamId -> { rpi, wp, owp, oowp, w, l })
export function rpi(results) {
  const games = new Map();
  const add = (id, opp, won) => {
    if (!games.has(id)) games.set(id, []);
    games.get(id).push({ opp, won });
  };
  for (const g of results) {
    add(g.a, g.b, g.winA);
    add(g.b, g.a, !g.winA);
  }
  // winning percentage of `id`, leaving out games against `except`
  const wpWithout = (id, except) => {
    let w = 0, n = 0;
    for (const x of games.get(id)) {
      if (x.opp === except) continue;
      n++;
      if (x.won) w++;
    }
    return n ? w / n : null;
  };
  const mean = (values) => {
    let s = 0, n = 0;
    for (const v of values) if (v !== null) { s += v; n++; }
    return n ? s / n : null;
  };
  const owp = new Map();
  for (const [id, list] of games) owp.set(id, mean(list.map((x) => wpWithout(x.opp, id))));
  const out = new Map();
  for (const [id, list] of games) {
    const w = list.filter((x) => x.won).length;
    const wp = w / list.length;
    const o = owp.get(id);
    const oo = mean(list.map((x) => owp.get(x.opp)));
    // with no usable opponents, treat the missing parts as .500
    out.set(id, { rpi: 0.25 * wp + 0.5 * (o ?? 0.5) + 0.25 * (oo ?? 0.5), wp, owp: o, oowp: oo, w, l: list.length - w });
  }
  return out;
}
