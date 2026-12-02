/* deal-lab.js — points per deal, A vs B, one deal at a time (low noise).
 *     node tools/deal-lab.js A B [--deals 4000] [--seed 1] [--peg-only] [--disc-only]
 * Each deal is played twice with the same cards and cut, the two computers in
 * swapped seats. Reports A's points minus B's per deal (pegging, hands, crib),
 * with a 95% interval. Scores start 0-0, so this measures points, not wins.
 *   --peg-only   both throw with base:hard; only the pegging differs
 *   --disc-only  both peg with base:hard; only the throw differs
 */
"use strict";
const S = require("../js/score.js");
const E = require("../js/engine.js");
const { loadPlayer, aiContext, mulberry32, rngFor } = require("./arena.js");

const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf("--" + n); if (i < 0) return d; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const has = (n) => { const i = argv.indexOf("--" + n); if (i < 0) return false; argv.splice(i, 1); return true; };
const deals = Number(flag("deals", 4000)), seed0 = Number(flag("seed", 1));
const pegOnly = has("peg-only"), discOnly = has("disc-only");
const mk = (s) => s.startsWith("cheat") ? Object.assign(loadPlayer(s.replace("cheat", "base")), { cheat: true, spec: s }) : loadPlayer(s);
const A = mk(argv[0] || "new:hard"), B = loadPlayer(argv[1] || "base:hard"), BASE = loadPlayer("base:hard");

function deal(seats, seed, leg) {
  let st = E.initGame([{ uid: "p0" }, { uid: "p1" }], rngFor(seed, -1, 1));
  const ai = [mulberry32(seed * 7 + 1 + leg * 13), mulberry32(seed * 11 + 5 + leg * 13)];
  const pts = [[0, 0, 0], [0, 0, 0]];   // [peg, hand, crib] per seat
  let before = null;
  for (let k = 0; k < 300; k++) {
    let a;
    if (st.phase === "discard") {
      const seat = st.dealt[0].length ? 1 : 0, p = pegOnly ? BASE : seats[seat];
      a = { type: "discard", by: st.uids[seat], cards: p.ai.chooseDiscard(st.hands[seat], st.dealer === seat, p.level, ai[seat], { myScore: 0, oppScore: 0, target: 121 }).cards };
    } else if (st.phase === "cut") a = { type: "cut", by: st.uids[1 - st.dealer] };
    else if (st.phase === "pegging") {
      if (!before) before = st.scores.slice();
      const seat = st.peg.turn, p = discOnly ? BASE : seats[seat];
      const ctx = aiContext(st, seat, p.level);
      // MEASUREMENT ONLY ("cheat:hard"): the old search told the opponent's real
      // cards, to see how much any honest pegging improvement could possibly gain
      if (p.cheat) { const opp = st.hands[1 - seat]; ctx.seen = []; for (let c = 0; c < 52; c++) if (!opp.includes(c)) ctx.seen.push(c); }
      a = { type: "play", by: st.uids[seat], card: p.ai.choosePlay(ctx, ai[seat]).card };
    } else {
      const sc = st.scores.slice();
      if (st.show.who != null) sc[st.show.who] -= st.show.points;
      for (const s of [0, 1]) {
        pts[s][0] = sc[s] - before[s];
        pts[s][1] = S.handValue(st.dealt[s], st.starter, false);
      }
      pts[st.dealer][2] = S.handValue(st.crib, st.starter, true);
      return pts;
    }
    const r = E.applyAction(st, a, rngFor(seed, st.handNumber, a.type === "cut" ? 2 : 9));
    if (!r.ok) throw new Error(r.error);
    st = r.state;
  }
  throw new Error("deal did not end");
}

const xs = [[], [], [], []];
for (let d = 0; d < deals; d++) {
  const seed = (seed0 * 1000003 + d * 7919) >>> 0;
  const g1 = deal([A, B], seed, 0), g2 = deal([B, A], seed, 1);
  const net = (i) => (g1[0][i] - g1[1][i]) + (g2[1][i] - g2[0][i]);
  const v = [net(0), net(1), net(2)];
  v.push(v[0] + v[1] + v[2]);
  for (let i = 0; i < 4; i++) xs[i].push(v[i] / 2);
}
const st = (x) => { const n = x.length, m = x.reduce((a, b) => a + b, 0) / n; const sd = Math.sqrt(x.reduce((a, b) => a + (b - m) * (b - m), 0) / (n - 1)); return `${m >= 0 ? "+" : ""}${m.toFixed(3)} ±${(1.96 * sd / Math.sqrt(n)).toFixed(3)}`; };
console.log(`${A.spec} vs ${B.spec}${pegOnly ? " (peg only)" : discOnly ? " (throw only)" : ""}, ${deals} mirrored deals, A minus B per deal:`);
console.log(`  peg ${st(xs[0])}   hand ${st(xs[1])}   crib ${st(xs[2])}   total ${st(xs[3])}`);
