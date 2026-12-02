/* ============================================================================
 * build-ai-data.js — generates js/ai-data.js, the tables behind Hard (2026-12).
 *
 *     node tools/build-ai-data.js [deals=40000]
 *
 * Deterministic (fixed seeds), so a rerun gives the same file.
 *
 * 1. HOW A SOUND PLAYER THROWS. The opponent model in js/ai-hard.js
 *    (modelThrow) keeps the best average hand plus/minus what the two thrown
 *    cards are worth in a crib. That crib worth depends on how the OTHER
 *    player throws, so the tables are found by going round the loop a few
 *    times (fixed point), separately for a dealer (who throws to its own crib)
 *    and a non-dealer (who throws to the enemy's):
 *       crD[(lo*13+hi)*2+suited]  crib value when the thrower deals
 *       crP[...]                  crib value when the thrower does not deal
 *       ptD[i*13+j] / ptP[...]    how often a dealer / non-dealer throws ranks i<=j
 * 2. WHAT A DEAL IS WORTH. Self-played deals (that discard model + Hard's
 *    pegging search, points only) give the joint spread of every scoring step:
 *    heels, pegging by each side, non-dealer's hand, dealer's hand, crib.
 *       peg   [ponePeg, dealerPeg, weight] triples
 *       ohP / ohD   spread of a non-dealer's / dealer's hand (0..29)
 * 3. THE BOARD. From that spread, worked backwards from 121 in the real
 *    counting order (heels, pegging, non-dealer's hand, dealer's hand + crib),
 *    the chance the non-dealer wins from every pair of scores at the start of
 *    a deal: w = 121×121 values, uint16 little-endian, base64.
 * ==========================================================================*/
"use strict";
const fs = require("fs");
const path = require("path");
const S = require("../js/score.js");
const E = require("../js/engine.js");
const H = require("../js/ai-hard.js");

const DEALS = parseInt(process.argv[2], 10) || 40000;
const TAU = H.OPT.tau;

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
H.init();
const { RK, SU } = H._tables();
const byRank = (a, b) => RK[a] - RK[b] || a - b;
const t0 = Date.now();
const log = (s) => console.log(`  [${((Date.now() - t0) / 1000).toFixed(0)} s] ${s}`);

// ------------------------------------------------------------ 1. throw model
const CribEV = require("../js/crib-ev.js");
let crD = new Float64Array(338), crP = new Float64Array(338);
for (let lo = 0; lo < 13; lo++) for (let hi = lo; hi < 13; hi++) for (let s = 0; s < 2; s++) {
  const a = lo, b = s ? hi : 13 + hi;                // same suit or not
  if (lo === hi && s) continue;
  crD[(lo * 13 + hi) * 2 + s] = crP[(lo * 13 + hi) * 2 + s] = CribEV.cribEV(a, b);
}
for (let lo = 0; lo < 13; lo++) { crD[(lo * 13 + lo) * 2 + 1] = crD[(lo * 13 + lo) * 2]; crP[(lo * 13 + lo) * 2 + 1] = crP[(lo * 13 + lo) * 2]; }

function cribTable(throwerDeals, samples, rng) {
  const out = new Float64Array(338);
  for (let lo = 0; lo < 13; lo++) for (let hi = lo; hi < 13; hi++) for (let s = 0; s < 2; s++) {
    const idx = (lo * 13 + hi) * 2 + s;
    if (lo === hi && s) { out[idx] = NaN; continue; }
    const a = lo, b = s ? hi : 13 + hi;
    const pool = [];
    for (let c = 0; c < 52; c++) if (c !== a && c !== b) pool.push(c);
    let tot = 0;
    const six = new Array(6);
    for (let k = 0; k < samples; k++) {
      for (let i = 0; i < 7; i++) {
        const j = i + Math.floor(rng() * (pool.length - i));
        const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
      }
      for (let i = 0; i < 6; i++) six[i] = pool[i];
      six.sort(byRank);
      const p = H.modelThrow(six, !throwerDeals, TAU, rng);
      const T = H._tables();
      tot += H.score5(a, b, six[T.TH_I[p]], six[T.TH_J[p]], pool[6], true);
    }
    out[idx] = tot / samples;
  }
  for (let lo = 0; lo < 13; lo++) out[(lo * 13 + lo) * 2 + 1] = out[(lo * 13 + lo) * 2];
  return out;
}
const rng1 = mulberry32(20261201);
for (let it = 0; it < 4; it++) {
  H.setData({ crD: Array.from(crD), crP: Array.from(crP) });
  const nD = cribTable(true, it < 3 ? 3000 : 12000, rng1);
  const nP = cribTable(false, it < 3 ? 3000 : 12000, rng1);
  let dd = 0;
  for (let i = 0; i < 338; i++) dd = Math.max(dd, Math.abs(nD[i] - crD[i]), Math.abs(nP[i] - crP[i]));
  crD = nD; crP = nP;
  log(`crib tables, round ${it + 1}: biggest change ${dd.toFixed(3)}`);
}
function throwFreq(dealer, samples, rng) {
  const f = new Float64Array(169), six = new Array(6), deck = [];
  for (let c = 0; c < 52; c++) deck.push(c);
  const T = H._tables();
  for (let k = 0; k < samples; k++) {
    for (let i = 0; i < 6; i++) {
      const j = i + Math.floor(rng() * (52 - i));
      const t = deck[i]; deck[i] = deck[j]; deck[j] = t;
      six[i] = deck[i];
    }
    six.sort(byRank);
    const p = H.modelThrow(six, dealer, TAU, rng);
    const x = RK[six[T.TH_I[p]]], y = RK[six[T.TH_J[p]]];
    f[Math.min(x, y) * 13 + Math.max(x, y)] += 1 / samples;
  }
  return f;
}
H.setData({ crD: Array.from(crD), crP: Array.from(crP) });
const ptD = throwFreq(true, 400000, rng1), ptP = throwFreq(false, 400000, rng1);
const r4 = (x) => Math.round(x * 10000) / 10000;
const base = { crD: Array.from(crD, r4), crP: Array.from(crP, r4), ptD: Array.from(ptD, (x) => Math.round(x * 1e6) / 1e6), ptP: Array.from(ptP, (x) => Math.round(x * 1e6) / 1e6) };
H.setData(base);
log("throw frequencies done");

// ------------------------------------------------------- 2. self-played deals
H.OPT.board = false;
const worlds0 = H.OPT.worlds; H.OPT.worlds = 8;
const tally = new Map();            // "heels,pp,dp,ph,dh,cr" -> count
const pegT = new Map(), ohP = new Float64Array(30), ohD = new Float64Array(30);
const sums = [0, 0, 0, 0, 0, 0];
for (let d = 0; d < DEALS; d++) {
  const rng = mulberry32((d * 2654435761 + 7) >>> 0);
  let st = E.initGame([{ uid: "p0", name: "A" }, { uid: "p1", name: "B" }], rng);
  const dealer = st.dealer, pone = 1 - dealer;
  let afterCut = null, res = null;
  for (let steps = 0; steps < 200 && !res; steps++) {
    let a;
    if (st.phase === "discard") {
      const seat = st.dealt[0].length ? 1 : 0;
      const opts = H.analyse(st.hands[seat], seat === dealer);
      let best = opts[0];
      for (const o of opts) if (o.value > best.value) best = o;
      a = { type: "discard", by: st.uids[seat], cards: best.throw };
    } else if (st.phase === "cut") {
      a = { type: "cut", by: st.uids[pone] };
    } else if (st.phase === "pegging") {
      if (!afterCut) afterCut = st.scores.slice();
      const seat = st.peg.turn;
      const pub = E.publicView(st), priv = E.privateView(st, st.uids[seat]);
      const legal = E.legalPlays(st, seat);
      let card = legal[0];
      if (legal.length > 1) {
        const ctx = {
          hand: priv.hand, seq: pub.pegSeq, myScore: 0, oppScore: 0,
          oppCards: seat === 0 ? pub.handSize1 : pub.handSize0, target: 121, fiveCard: false,
          dealer: seat === dealer, thrown: priv.thrown, starter: pub.starter,
          oppPlayed: seat === 0 ? pub.pegPlayed1 : pub.pegPlayed0, myPlayed: seat === 0 ? pub.pegPlayed0 : pub.pegPlayed1,
        };
        card = H.play(ctx, legal, rng).card;
      }
      a = { type: "play", by: st.uids[seat], card };
    } else {
      // show: pegging is over
      const sc = st.scores.slice();
      if (st.show.who != null) sc[st.show.who] -= st.show.points;
      const heels = afterCut[dealer];
      res = {
        heels, pp: sc[pone] - afterCut[pone], dp: sc[dealer] - afterCut[dealer],
        ph: S.handValue(st.dealt[pone], st.starter, false),
        dh: S.handValue(st.dealt[dealer], st.starter, false),
        cr: S.handValue(st.crib, st.starter, true),
      };
      break;
    }
    const r = E.applyAction(st, a, rng);
    if (!r.ok) throw new Error(r.error);
    st = r.state;
  }
  if (!res) throw new Error("deal did not finish");
  const k = [res.heels, res.pp, res.dp, res.ph, res.dh, res.cr].join(",");
  tally.set(k, (tally.get(k) || 0) + 1);
  const pk = res.pp + "," + res.dp;
  pegT.set(pk, (pegT.get(pk) || 0) + 1);
  ohP[res.ph]++; ohD[res.dh]++;
  sums[0] += res.heels; sums[1] += res.pp; sums[2] += res.dp; sums[3] += res.ph; sums[4] += res.dh; sums[5] += res.cr;
  if ((d + 1) % 10000 === 0) log(`${d + 1} deals`);
}
H.OPT.worlds = worlds0; H.OPT.board = true;
log(`per deal: heels ${(sums[0] / DEALS).toFixed(3)} pone peg ${(sums[1] / DEALS).toFixed(2)} dealer peg ${(sums[2] / DEALS).toFixed(2)} pone hand ${(sums[3] / DEALS).toFixed(2)} dealer hand ${(sums[4] / DEALS).toFixed(2)} crib ${(sums[5] / DEALS).toFixed(2)}`);

// ------------------------------------------------------------- 3. the board
const rows = [];
for (const [k, n] of tally) { const v = k.split(",").map(Number); v.push(n / DEALS); rows.push(v); }
const W = new Float64Array(122 * 122);
for (let s = 2; s <= 242; s++) {
  for (let a = Math.max(1, s - 121); a <= Math.min(121, s - 1); a++) {
    const b = s - a;
    let v = 0;
    for (const [heels, pp, dp, ph, dh, cr, w] of rows) {
      let o;
      if (heels >= b) o = 0;
      else {
        const b1 = b - heels;
        if (pp >= a) o = dp >= b1 ? 0.5 : 1;
        else if (dp >= b1) o = 0;
        else {
          const a1 = a - pp, b2 = b1 - dp;
          if (ph >= a1) o = 1;
          else if (dh + cr >= b2) o = 0;
          else o = 1 - W[(b2 - dh - cr) * 122 + (a1 - ph)];
        }
      }
      v += w * o;
    }
    W[a * 122 + b] = v;
  }
}
log(`board: non-dealer wins from 121-121 (start of game) ${(W[121 * 122 + 121] * 100).toFixed(1)}%, tied at 115 ${(W[6 * 122 + 6] * 100).toFixed(1)}%, tied at 105 ${(W[16 * 122 + 16] * 100).toFixed(1)}%`);
const bytes = Buffer.alloc(121 * 121 * 2);
for (let a = 1; a <= 121; a++) for (let b = 1; b <= 121; b++) {
  const q = Math.max(0, Math.min(65535, Math.round(W[a * 122 + b] * 65535)));
  bytes.writeUInt16LE(q, 2 * ((a - 1) * 121 + (b - 1)));
}
const peg = [];
for (const [k, n] of [...pegT].sort((x, y) => y[1] - x[1])) { const [p, d] = k.split(",").map(Number); peg.push(p, d, +(n / DEALS).toFixed(6)); }
const data = Object.assign({}, base, {
  peg, ohP: Array.from(ohP, (x) => +(x / DEALS).toFixed(6)), ohD: Array.from(ohD, (x) => +(x / DEALS).toFixed(6)),
  w: bytes.toString("base64"),
});

const out = `/* ============================================================================
 * ai-data.js — GENERATED FILE. Do not edit by hand.
 *     node tools/build-ai-data.js ${DEALS}
 * The tables behind Hard: how a sound player throws (crD crP ptD ptP), what a
 * deal is worth (peg ohP ohD) and the board (w: the chance the non-dealer wins
 * from every pair of scores as a deal starts). See tools/build-ai-data.js.
 * ==========================================================================*/
(function (root) {
  const DATA = ${JSON.stringify(data)};
  if (typeof module !== "undefined" && module.exports) module.exports = DATA;
  if (typeof root !== "undefined") root.AIData = DATA;
})(typeof self !== "undefined" ? self : this);
`;
fs.writeFileSync(path.join(__dirname, "..", "js", "ai-data.js"), out, "utf8");
log(`wrote js/ai-data.js (${(out.length / 1024).toFixed(0)} KB)`);
