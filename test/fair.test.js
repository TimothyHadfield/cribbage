/* fair.test.js — the computer only knows what its seat can see.
 *     node test/fair.test.js
 *
 * For hundreds of real positions where the computer must choose, the cards it
 * cannot see (your hand, your throw, the rest of the deck) are shuffled among
 * themselves. Its view (js/local.js aiContext, the one the page uses) and its
 * decision with the same coin flips must not change. A computer that peeked at
 * any hidden card would change its mind in some of them.
 */
globalThis.Score = require("../js/score.js");
globalThis.CribEV = require("../js/crib-ev.js");
globalThis.Engine = require("../js/engine.js");
globalThis.AI = require("../js/ai.js");
const Local = require("../js/local.js");
const E = globalThis.Engine, AI = globalThis.AI;

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let passed = 0, checked = 0;
const failures = [];
const CPU = 1;

/** The same state with every card hidden from the computer swapped for another hidden card. */
function scramble(st, rng) {
  const s = JSON.parse(JSON.stringify(st));
  const visible = new Set([].concat(s.hands[CPU], s.thrown[CPU], s.dealt[CPU], s.peg.played[0], s.peg.played[1], s.starter == null ? [] : [s.starter]));
  const hidden = [];
  for (let c = 0; c < 52; c++) if (!visible.has(c)) hidden.push(c);
  const perm = hidden.slice();
  for (let i = perm.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
  const map = new Map(hidden.map((c, i) => [c, perm[i]]));
  const sw = (arr) => arr.map((c) => (map.has(c) ? map.get(c) : c));
  s.hands[0] = sw(s.hands[0]); s.dealt[0] = sw(s.dealt[0]); s.thrown[0] = sw(s.thrown[0]);
  s.crib = sw(s.crib); s.deck = sw(s.deck);
  return s;
}

for (let g = 0; g < 12; g++) {
  const rng = mulberry32(777 + g);
  let st = E.initGame([{ uid: "you", name: "You" }, { uid: "cpu", name: "Computer" }], rng);
  for (let steps = 0; st.winner === null && steps < 3000; steps++) {
    let a;
    if (st.phase === "discard") {
      const seat = st.dealt[0].length ? 1 : 0;
      a = { type: "discard", by: st.uids[seat], cards: AI.chooseDiscard(st.hands[seat], st.dealer === seat, "hard", rng,
        { myScore: st.scores[seat], oppScore: st.scores[1 - seat], target: 121 }).cards };
    } else if (st.phase === "cut") a = { type: "cut", by: st.uids[1 - st.dealer] };
    else if (st.phase === "pegging") {
      const seat = st.peg.turn;
      if (seat === CPU && E.legalPlays(st, seat).length > 1) {
        const other = scramble(st, rng);
        const c1 = Local._aiContext(CPU, st), c2 = Local._aiContext(CPU, other);
        const same = JSON.stringify(c1) === JSON.stringify(c2);
        const d1 = AI.choosePlay(c1, mulberry32(5 + steps)).card, d2 = AI.choosePlay(c2, mulberry32(5 + steps)).card;
        checked++;
        if (same && d1 === d2) passed++;
        else failures.push(`game ${g} step ${steps}: view same=${same}, decision ${d1} vs ${d2}`);
      }
      a = { type: "play", by: st.uids[seat], card: AI.choosePlay(Local._aiContext(seat, st), rng).card };
    } else a = { type: "next", by: st.uids[0] };
    const r = E.applyAction(st, a, rng);
    if (!r.ok) throw new Error(r.error);
    st = r.state;
  }
}

if (checked < 200) failures.push(`only ${checked} positions checked`);
console.log(failures.length ? `\n  ${passed}/${checked} passed, ${failures.length} FAILED\n` : `\n  fair — the computer's view and choice are unchanged by hidden cards in ${passed} positions\n`);
for (const f of failures.slice(0, 10)) console.log("  ✗ " + f);
if (failures.length) process.exit(1);
