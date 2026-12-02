/* same-as-baseline.test.js — with the experimental switches off (their default),
 * js/ai.js decides exactly as the frozen 2026-12-01 baseline at every level.
 *     node test/same-as-baseline.test.js
 */
"use strict";
const E = require("../js/engine.js");
const NEW = require("../js/ai.js");
const OLD = require("./baseline/ai.js");
const { aiContext, mulberry32 } = require("../tools/arena.js");

let same = 0, diff = 0;
for (const level of ["easy", "medium", "hard"]) {
  for (let g = 0; g < 4; g++) {
    const rng = mulberry32(300 + g);
    let st = E.initGame([{ uid: "p0" }, { uid: "p1" }], rng);
    for (let k = 0; st.winner === null && k < 3000; k++) {
      let a;
      const seed = 1000 + k;
      if (st.phase === "discard") {
        const seat = st.dealt[0].length ? 1 : 0;
        const pos = { myScore: st.scores[seat], oppScore: st.scores[1 - seat], target: 121 };
        const n = NEW.chooseDiscard(st.hands[seat], st.dealer === seat, level, mulberry32(seed), pos).cards;
        const o = OLD.chooseDiscard(st.hands[seat], st.dealer === seat, level, mulberry32(seed)).cards;
        if (n.join() === o.join()) same++; else diff++;
        a = { type: "discard", by: st.uids[seat], cards: n };
      } else if (st.phase === "cut") a = { type: "cut", by: st.uids[1 - st.dealer] };
      else if (st.phase === "pegging") {
        const seat = st.peg.turn, ctx = aiContext(st, seat, level);
        const n = NEW.choosePlay(ctx, mulberry32(seed)), o = OLD.choosePlay(ctx, mulberry32(seed));
        if (n.card === o.card && n.why === o.why) same++; else diff++;
        a = { type: "play", by: st.uids[seat], card: n.card };
      } else a = { type: "next", by: st.uids[0] };
      st = E.applyAction(st, a, rng).state;
    }
  }
}
console.log(diff ? `\n  ${diff} of ${same + diff} decisions DIFFER from the baseline\n` : `\n  same as baseline — ${same} decisions identical\n`);
if (diff || same < 500) process.exit(1);
