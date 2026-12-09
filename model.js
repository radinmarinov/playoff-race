/* Live playoff-odds model for the Sleeper league, week 14 (final regular-season week).
 * Runs in the browser (index.html) and in Node 18+ (record.js) unchanged.
 *
 * Per starter: final = live points + Sleeper projection x share of that player's NFL game left.
 * Team uncertainty uses Sleeper's formula: sd = (M - X) / sqrt(1 + 10 (1 - X/M)).
 * Matchup win chance = normal approximation; playoff odds = Monte Carlo over all 12 teams,
 * seeded by wins then points for, top 8 make it. */
(function (root) {
  const CFG = {
    league: "1395824632350638080",
    season: 2026,
    week: 14,
    playoffTeams: 8,
    sims: 40000,
  };
  const SLEEPER = "https://api.sleeper.app/v1";
  const POS = ["QB", "RB", "WR", "TE", "K", "DEF"];

  async function getJSON(url) {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error(url + " -> HTTP " + r.status);
    return r.json();
  }

  function projectedPoints(stats, scoring) {
    if (!stats) return 0;
    let s = 0, hit = false;
    for (const k in scoring) {
      if (stats[k] != null && scoring[k]) { s += stats[k] * scoring[k]; hit = true; }
    }
    if (!hit || s === 0) return stats.pts_std || 0;
    return s;
  }

  // share of each NFL team's game still to play: 1 before kickoff, 0 when final
  function gameShares(espn) {
    const left = {}, games = [];
    for (const e of espn.events || []) {
      const st = e.status || {}, type = (st.type || {}).state;
      const period = st.period || 0, clock = st.clock || 0;
      let share = 1;
      if (type === "post") share = 0;
      else if (type === "in") share = period > 4 ? 0.02 : Math.min(1, Math.max(0, ((4 - period) * 900 + clock) / 3600));
      const teams = e.competitions[0].competitors.map(c => c.team.abbreviation);
      teams.forEach(t => { left[t === "WSH" ? "WAS" : t] = share; });
      games.push({ teams, state: type, start: e.date, share });
    }
    return { left, games };
  }

  function normCdf(x) {
    // Abramowitz-Stegun approximation
    const t = 1 / (1 + 0.2316419 * Math.abs(x));
    const d = 0.3989423 * Math.exp(-x * x / 2);
    const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
    return x > 0 ? 1 - p : p;
  }

  function mulberry(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  async function snapshot() {
    const L = SLEEPER + "/league/" + CFG.league;
    const posQ = POS.map(p => "position[]=" + p).join("&");
    const [league, rosters, users, matchups, proj, espn] = await Promise.all([
      getJSON(L),
      getJSON(L + "/rosters"),
      getJSON(L + "/users"),
      getJSON(L + "/matchups/" + CFG.week),
      getJSON(`https://api.sleeper.com/projections/nfl/${CFG.season}/${CFG.week}?season_type=regular&${posQ}`),
      getJSON(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?seasontype=2&week=${CFG.week}&dates=${CFG.season}`),
    ]);
    const scoring = league.scoring_settings || {};
    const P = {};
    for (const x of proj) P[x.player_id] = { pts: projectedPoints(x.stats, scoring), team: x.team, name: x.player ? (x.player.first_name + " " + x.player.last_name) : x.player_id };
    const { left, games } = gameShares(espn);

    const uname = {}, ulogo = {};
    for (const u of users) {
      uname[u.user_id] = ((u.metadata && u.metadata.team_name) || u.display_name || "").trim();
      // team logo if the owner uploaded one, otherwise their Sleeper avatar
      ulogo[u.user_id] = (u.metadata && u.metadata.avatar) || (u.avatar ? "https://sleepercdn.com/avatars/thumbs/" + u.avatar : null);
    }
    const teams = {};
    for (const r of rosters) {
      const s = r.settings;
      teams[r.roster_id] = {
        rid: r.roster_id, name: uname[r.owner_id] || ("Team " + r.roster_id), logo: ulogo[r.owner_id] || null,
        wins: s.wins, losses: s.losses, pf: s.fpts + (s.fpts_decimal || 0) / 100,
      };
    }
    const games14 = {};
    for (const m of matchups) {
      const t = teams[m.roster_id];
      let cur = 0, mu = 0;
      (m.starters || []).forEach((pid, i) => {
        if (!pid || pid === "0") return;
        const live = (m.starters_points || [])[i] || 0;
        const p = P[pid], share = p ? (left[p.team] != null ? left[p.team] : (p.team ? 1 : 0)) : 0;
        const rem = p ? p.pts * share : 0;
        cur += live; mu += live + rem;
      });
      t.cur = m.points != null ? m.points : cur;
      t.mu = mu + (t.cur - cur);
      // Sleeper's team standard deviation: (M - X) / sqrt(1 + 10 (1 - X/M)),
      // M = projected final, X = points so far (about 0.30 M before kickoff)
      const M = t.mu, X = t.cur;
      t.sd = M > X && M > 0 ? (M - X) / Math.sqrt(1 + 10 * (1 - X / M)) : 0;
      (games14[m.matchup_id] = games14[m.matchup_id] || []).push(m.roster_id);
    }
    const pairs = Object.values(games14).filter(g => g.length === 2);
    for (const [a, b] of pairs) {
      const A = teams[a], B = teams[b], s = Math.sqrt(A.sd * A.sd + B.sd * B.sd);
      A.wp = s > 0 ? normCdf((A.mu - B.mu) / s) : (A.mu > B.mu ? 1 : A.mu < B.mu ? 0 : 0.5);
      B.wp = 1 - A.wp;
      A.opp = b; B.opp = a;
    }

    // Monte Carlo playoff odds
    const ids = Object.keys(teams).map(Number);
    // fixed seed: same inputs always give the same odds, so the line only moves when scores,
    // lineups or projections move (not from simulation noise)
    const rand = mulberry(CFG.week * 7919);
    const gauss = () => { let u = 0, v = 0; while (!u) u = rand(); v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    const made = {}; ids.forEach(i => made[i] = 0);
    const sc = {};
    for (let n = 0; n < CFG.sims; n++) {
      for (const i of ids) { const t = teams[i]; sc[i] = t.sd > 0 ? Math.max(t.cur, t.mu + t.sd * gauss()) : t.mu; }
      const key = ids.map(i => {
        const t = teams[i]; let w = t.wins;
        if (t.opp != null && sc[i] > sc[t.opp]) w += 1;
        return [i, w * 100000 + t.pf + sc[i]];
      }).sort((x, y) => y[1] - x[1]);
      for (let k = 0; k < CFG.playoffTeams; k++) made[key[k][0]]++;
    }
    for (const i of ids) teams[i].po = made[i] / CFG.sims;

    const live = games.filter(g => g.state === "in").length;
    const done = games.filter(g => g.state === "post").length;
    return { t: Date.now(), teams, pairs, games, live, done, total: games.length };
  }

  // compact form stored in history.json
  function compact(s) {
    const o = { t: s.t, live: s.live, done: s.done, x: {} };
    for (const i in s.teams) {
      const t = s.teams[i];
      o.x[i] = [Math.round(t.po * 1000) / 1000, Math.round((t.wp != null ? t.wp : 0) * 1000) / 1000,
        Math.round(t.cur * 100) / 100, Math.round(t.mu * 10) / 10];
    }
    return o;
  }

  const api = { CFG, snapshot, compact };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.LiveOdds = api;
})(typeof window !== "undefined" ? window : globalThis);
