// Appends one snapshot to data/history.json.
// Exit code 0: keep recording. Exit code 3: no game live and none starting within 45 minutes.
const fs = require("fs");
const path = require("path");
if (typeof fetch === "undefined") {
  // Node < 18 (local testing only)
  const https = require("https");
  global.fetch = url => new Promise((res, rej) => {
    https.get(url, { headers: { "User-Agent": "live-odds" } }, r => {
      let b = ""; r.on("data", c => b += c);
      r.on("end", () => res({ ok: r.statusCode < 300, status: r.statusCode, json: async () => JSON.parse(b) }));
    }).on("error", rej);
  });
}
const M = require("./model.js");
const FILE = path.join(__dirname, "data", "history.json");

(async () => {
  let h = { points: [] };
  try { h = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) { /* first run */ }
  const s = await M.snapshot();
  h.meta = {
    week: M.CFG.week, updated: s.t,
    teams: Object.fromEntries(Object.values(s.teams).map(t => [t.rid, { name: t.name, logo: t.logo, wins: t.wins, losses: t.losses, pf: Math.round(t.pf * 100) / 100 }])),
    pairs: s.pairs,
    games: s.games.map(g => ({ teams: g.teams, state: g.state, start: g.start })),
  };
  const last = h.points[h.points.length - 1];
  const c = M.compact(s);
  // skip a duplicate pre-game point when nothing has changed
  if (!(last && s.live === 0 && JSON.stringify(last.x) === JSON.stringify(c.x) && last.live === 0)) h.points.push(c);
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(h));
  const soon = s.games.some(g => g.state === "pre" && new Date(g.start) - Date.now() < 45 * 60000);
  console.log(new Date(s.t).toISOString(), "live", s.live, "done", s.done + "/" + s.total, "points", h.points.length);
  process.exit(s.live > 0 || soon ? 0 : 3);
})().catch(e => { console.error(e); process.exit(1); });
