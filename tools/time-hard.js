/* time-hard.js — CPU time of one Hard decision (fastest of several tries each).
 *     node tools/time-hard.js
 * The page budget rule: about 300 ms here ≈ 1 s on an iPhone.
 */
"use strict";
const E = require("../js/engine.js");
const AI = require("../js/ai.js");
const { aiContext, mulberry32 } = require("./arena.js");

const disc = [], play = [];
function fastest(fn, reps) { let b = 1e9; for (let i = 0; i < reps; i++) { const t = process.hrtime.bigint(); fn(); const d = Number(process.hrtime.bigint() - t) / 1e6; if (d < b) b = d; } return b; }
for (let g = 0; g < 6; g++) {
  const rng = mulberry32(900 + g);
  let st = E.initGame([{ uid: "p0" }, { uid: "p1" }], rng);
  for (let k = 0; st.winner === null && k < 3000; k++) {
    let a;
    if (st.phase === "discard") {
      const seat = st.dealt[0].length ? 1 : 0;
      const pos = { myScore: st.scores[seat], oppScore: st.scores[1 - seat], target: 121 };
      disc.push(fastest(() => AI.chooseDiscard(st.hands[seat], st.dealer === seat, "hard", mulberry32(1), pos), 3));
      a = { type: "discard", by: st.uids[seat], cards: AI.chooseDiscard(st.hands[seat], st.dealer === seat, "hard", rng, pos).cards };
    } else if (st.phase === "cut") a = { type: "cut", by: st.uids[1 - st.dealer] };
    else if (st.phase === "pegging") {
      const seat = st.peg.turn, ctx = aiContext(st, seat, "hard");
      if (E.legalPlays(st, seat).length > 1) play.push(fastest(() => AI.choosePlay(ctx, mulberry32(1)), 3));
      a = { type: "play", by: st.uids[seat], card: AI.choosePlay(ctx, rng).card };
    } else a = { type: "next", by: st.uids[0] };
    st = E.applyAction(st, a, rng).state;
  }
}
const rep = (n, xs) => { xs.sort((a, b) => a - b); const q = (p) => xs[Math.floor(p * (xs.length - 1))].toFixed(1); console.log(`  ${n}: ${xs.length} decisions, median ${q(0.5)} ms, 95th ${q(0.95)} ms, worst ${q(1)} ms`); };
rep("discard", disc); rep("play", play);
