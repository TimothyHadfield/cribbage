/* infer-check.js — how close are Hard's imagined opponent hands to the real one?
 *     node tools/infer-check.js [deals=300]
 * Measurement only: reads the real hidden hand AFTER the decision to score the guess.
 * Prints, per setting, the average number of the opponent's hidden cards whose
 * RANK appears in an imagined hand (per hidden card, 0..1).
 */
"use strict";
const E = require("../js/engine.js");
const H = require("../js/ai-hard.js");
const AI = require("../js/ai.js");
const { aiContext, mulberry32 } = require("./arena.js");
const deals = Number(process.argv[2]) || 300;
const RK = (c) => c % 13;
const res = {};
const SETS = process.argv[3] ? JSON.parse(process.argv[3]) : [{ infer: 0 }, { infer: 1, beta: 0 }, { infer: 1, beta: 1 }, { infer: 1, beta: 3 }];
for (const setting of SETS) {
  let hits = 0, tot = 0, real = null;
  Object.assign(H.OPT, setting);
  H.OPT.onWorld = (hid, w) => {
    const ranks = real.map(RK);
    for (const c of hid) { const i = ranks.indexOf(RK(c)); if (i >= 0) { hits += w; ranks.splice(i, 1); } tot += w; }
  };
  for (let d = 0; d < deals; d++) {
    const rng = mulberry32(4000 + d);
    let st = E.initGame([{ uid: "p0" }, { uid: "p1" }], rng);
    for (let k = 0; k < 200 && st.phase !== "show"; k++) {
      let a;
      if (st.phase === "discard") {
        const seat = st.dealt[0].length ? 1 : 0;
        H.OPT.disc = 1;
        a = { type: "discard", by: st.uids[seat], cards: AI.chooseDiscard(st.hands[seat], st.dealer === seat, "hard", rng).cards };
      } else if (st.phase === "cut") a = { type: "cut", by: st.uids[1 - st.dealer] };
      else {
        const seat = st.peg.turn, ctx = aiContext(st, seat, "hard");
        real = st.hands[1 - seat];
        const legal = E.legalPlays(st, seat);
        let card = legal[0];
        if (legal.length > 1 && real.length) card = H.play(ctx, legal, rng).card;
        a = { type: "play", by: st.uids[seat], card };
      }
      st = E.applyAction(st, a, rng).state;
    }
  }
  H.OPT.onWorld = null;
  console.log(`  ${JSON.stringify(setting)}: ${(hits / tot).toFixed(3)} of hidden cards' ranks guessed (${tot} imagined cards)`);
}
