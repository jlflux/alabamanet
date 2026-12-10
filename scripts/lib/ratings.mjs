// NET-style ratings for high school basketball.
//
// The NCAA NET has two parts (since 2020-21):
//   1. Adjusted net efficiency - scoring margin adjusted for opponent and site.
//   2. Team Value Index (TVI)   - a results-only measure that rewards beating
//                                 good teams, especially away from home.
// High school box scores have no possession counts, so efficiency here is per game
// (points scored / allowed vs an average AHSAA team on a neutral floor).

export const DEFAULTS = {
  ridge: 0.25,       // prior strength, in games, pulling each team toward its class average
  capStart: Infinity, // margins beyond this many points would count at capSlope (off: it hurt predictions)
  capSlope: 0.5,
  tviShrink: 2,      // TVI = sum of result values / (games + tviShrink)
  weightEff: 0.5,    // NET blend weights (z-scores among AHSAA teams)
  weightTvi: 0.5,
  iters: 400,
  groupRidge: 10,   // games of evidence needed before a group mean moves off zero
};

// Standard normal CDF (Abramowitz-Stegun 7.1.26 via erf)
export function phi(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x / Math.SQRT2));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

function compress(m, o) {
  const a = Math.abs(m);
  if (a <= o.capStart) return m;
  return Math.sign(m) * (o.capStart + (a - o.capStart) * o.capSlope);
}

// games: [{ a, b, sa, sb, loc }] with loc = +1 when a is home, -1 when b is home, 0 neutral.
// ids:   array of team ids (any game team missing from ids is ignored).
// opts.groups (optional): Map id -> group key (e.g. classification). Each team is
// shrunk toward its group's average instead of toward zero.
export function fitEfficiency(games, ids, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const idx = new Map(ids.map((id, i) => [id, i]));
  const n = ids.length;
  const gkeys = [...new Set(ids.map((id) => opts.groups?.get(id) ?? "_"))];
  const gidx = new Map(gkeys.map((k, i) => [k, i]));
  const grp = Int32Array.from(ids, (id) => gidx.get(opts.groups?.get(id) ?? "_"));
  const G = gkeys.length;
  const gO = new Float64Array(G), gD = new Float64Array(G), gW = new Float64Array(G);
  // two observations per game: points by offense `off` against defense `def`
  const off = [], def = [], y = [], s = [];
  for (const g of games) {
    const i = idx.get(g.a), j = idx.get(g.b);
    if (i === undefined || j === undefined) continue;
    const mid = (g.sa + g.sb) / 2;
    const m = compress(g.sa - g.sb, o);
    off.push(i, j); def.push(j, i);
    y.push(mid + m / 2, mid - m / 2);
    s.push(g.loc / 2, -g.loc / 2);
  }
  const N = y.length;
  const O = new Float64Array(n), D = new Float64Array(n);
  const cnt = new Float64Array(n);
  for (let k = 0; k < N; k++) cnt[off[k]]++;
  let mu = N ? y.reduce((a, b) => a + b, 0) / N : 50;
  let h = 0;
  const numO = new Float64Array(n), numD = new Float64Array(n);
  for (let it = 0; it < o.iters; it++) {
    numO.fill(0);
    for (let k = 0; k < N; k++) numO[off[k]] += y[k] - mu - D[def[k]] - h * s[k];
    for (let t = 0; t < n; t++) O[t] = (numO[t] + o.ridge * gO[grp[t]]) / (cnt[t] + o.ridge);
    numD.fill(0);
    for (let k = 0; k < N; k++) numD[def[k]] += y[k] - mu - O[off[k]] - h * s[k];
    for (let t = 0; t < n; t++) D[t] = (numD[t] + o.ridge * gD[grp[t]]) / (cnt[t] + o.ridge);
    if (G > 1) {
      // group means (weighted by games played), lightly shrunk toward the overall mean
      gO.fill(0); gD.fill(0); gW.fill(0);
      for (let t = 0; t < n; t++) { const w = cnt[t]; gO[grp[t]] += w * O[t]; gD[grp[t]] += w * D[t]; gW[grp[t]] += w; }
      for (let q = 0; q < G; q++) { gO[q] /= gW[q] + o.groupRidge; gD[q] /= gW[q] + o.groupRidge; }
    }
    let sr = 0, shr = 0, ss = 0;
    for (let k = 0; k < N; k++) {
      const r = y[k] - O[off[k]] - D[def[k]];
      sr += r - h * s[k];
      shr += s[k] * (r - mu);
      ss += s[k] * s[k];
    }
    mu = sr / Math.max(N, 1);
    h = ss ? shr / ss : 0;
  }
  return { mu, hca: h, O, D, idx, games: N / 2, groupO: Object.fromEntries(gkeys.map((k, i) => [k, gO[i]])), groupD: Object.fromEntries(gkeys.map((k, i) => [k, gD[i]])) };
}

export function predictMargin(fit, a, b, loc) {
  const i = fit.idx.get(a), j = fit.idx.get(b);
  return (fit.O[i] - fit.D[i]) - (fit.O[j] - fit.D[j]) + fit.hca * loc;
}

export function predictScore(fit, a, b, loc) {
  const i = fit.idx.get(a), j = fit.idx.get(b);
  return [
    fit.mu + fit.O[i] + fit.D[j] + (fit.hca * loc) / 2,
    fit.mu + fit.O[j] + fit.D[i] - (fit.hca * loc) / 2,
  ];
}

// Re-centre so the average AHSAA team has O = D = 0 (AdjEM 0).
export function recentre(fit, memberIds) {
  const ii = memberIds.map((id) => fit.idx.get(id)).filter((i) => i !== undefined);
  if (!ii.length) return fit;
  const cO = ii.reduce((a, i) => a + fit.O[i], 0) / ii.length;
  const cD = ii.reduce((a, i) => a + fit.D[i], 0) / ii.length;
  for (let t = 0; t < fit.O.length; t++) { fit.O[t] -= cO; fit.D[t] -= cD; }
  fit.mu += cO + cD;
  return fit;
}

export function residualSigma(fit, games) {
  let ss = 0, k = 0;
  for (const g of games) {
    if (!fit.idx.has(g.a) || !fit.idx.has(g.b)) continue;
    const r = g.sa - g.sb - predictMargin(fit, g.a, g.b, g.loc);
    ss += r * r; k++;
  }
  return k ? Math.sqrt(ss / k) : 12;
}

// Out-of-sample check: fit on games before `splitDate`, score the games on/after it.
export function holdout(scored, ids, splitDate, opts = {}) {
  const train = scored.filter((g) => g.date < splitDate);
  const test = scored.filter((g) => g.date >= splitDate);
  if (train.length < 200 || test.length < 50) return null;
  const fit = fitEfficiency(train, ids, opts);
  const seen = new Set(train.flatMap((g) => [g.a, g.b]));
  let ss = 0, right = 0, k = 0;
  for (const g of test) {
    if (!seen.has(g.a) || !seen.has(g.b)) continue;
    const p = predictMargin(fit, g.a, g.b, g.loc);
    const m = g.sa - g.sb;
    ss += (m - p) ** 2; k++;
    if (Math.sign(p) === Math.sign(m)) right++;
  }
  if (k < 50) return null;
  return { games: k, rmse: Math.sqrt(ss / k), correct: right / k, splitDate };
}

// Full rating run.
//   teams:  [{ id, member }]
//   scored: games with scores  [{ a, b, sa, sb, loc, date }]
//   results: games with a winner (scored or forfeit) [{ a, b, winA, loc, date }]
export function rate({ teams, scored, results, sigma: sigmaIn, opts = {} }) {
  const o = { ...DEFAULTS, ...opts };
  const ids = teams.map((t) => t.id);
  const members = teams.filter((t) => t.member).map((t) => t.id);
  const fit = recentre(fitEfficiency(scored, ids, o), members);
  const sigma = sigmaIn ?? residualSigma(fit, scored) * 1.1;
  const em = (id) => { const i = fit.idx.get(id); return fit.O[i] - fit.D[i]; };
  const winProb = (a, b, loc) => phi(predictMargin(fit, a, b, loc) / sigma);

  // Share of AHSAA teams that would beat team x, with the AHSAA team at home / neutral / away.
  // A result's TVI value is measured against this: beating a team few could beat is worth a lot.
  const played = new Set(results.flatMap((g) => [g.a, g.b]));
  const memberEM = members.filter((id) => played.has(id)).map((id) => em(id));
  const beatShare = (x) => [1, 0, -1].map((loc) => {
    const ex = em(x);
    let sum = 0;
    for (const e of memberEM) sum += phi((e - ex + fit.hca * loc) / sigma);
    return memberEM.length ? sum / memberEM.length : 0.5;
  });

  const out = new Map();
  for (const t of teams) {
    const i = fit.idx.get(t.id);
    out.set(t.id, {
      id: t.id,
      adjO: fit.mu + fit.O[i],
      adjD: fit.mu + fit.D[i],
      adjEM: fit.O[i] - fit.D[i],
      tviSum: 0, n: 0, luck: 0, sos: 0, nSos: 0,
      beatShare: beatShare(t.id),
    });
  }
  for (const g of results) {
    const A = out.get(g.a), B = out.get(g.b);
    if (!A || !B) continue;
    // value of the result vs. the share of AHSAA teams expected to win the same game
    // (same opponent, same site): beatShare index 0 = home, 1 = neutral, 2 = away
    const site = (loc) => (loc > 0 ? 0 : loc < 0 ? 2 : 1);
    const pA = B.beatShare[site(g.loc)];
    const pB = A.beatShare[site(-g.loc)];
    A.tviSum += (g.winA ? 1 : 0) - pA; A.n++;
    B.tviSum += (g.winA ? 0 : 1) - pB; B.n++;
    const wa = winProb(g.a, g.b, g.loc);
    A.luck += (g.winA ? 1 : 0) - wa;
    B.luck += (g.winA ? 0 : 1) - (1 - wa);
    A.sos += em(g.b); A.nSos++;
    B.sos += em(g.a); B.nSos++;
  }
  for (const r of out.values()) {
    r.tvi = r.tviSum / (r.n + o.tviShrink);
    r.luck = r.n ? r.luck / r.n : 0;
    r.sos = r.nSos ? r.sos / r.nSos : null;
  }
  // NET blend: z-scores computed among AHSAA members who have played
  const pool = members.map((id) => out.get(id)).filter((r) => r.n > 0);
  const stat = (k) => {
    const v = pool.map((r) => r[k]);
    const m = v.reduce((a, b) => a + b, 0) / v.length;
    const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1;
    return [m, sd];
  };
  const [mE, sE] = stat("adjEM");
  const [mT, sT] = stat("tvi");
  for (const r of out.values()) {
    const z = o.weightEff * ((r.adjEM - mE) / sE) + o.weightTvi * ((r.tvi - mT) / sT);
    // expressed in AdjEM points so the number reads like a margin
    r.net = z * sE / (o.weightEff + o.weightTvi);
  }
  return { fit, sigma, ratings: out, winProb, em };
}

