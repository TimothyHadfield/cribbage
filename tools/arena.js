/* ============================================================================
 * arena.js — how strong is one computer against another, measured.
 *
 *     node tools/arena.js [A] [B] [--pairs 2000] [--seed 1] [--workers 2]
 *                         [--target 61] [--five] [--json]
 *
 *   A, B   who plays, as  <brain>:<level>
 *            new   js/ai.js (today's computer)
 *            base  test/baseline/ai.js (frozen 2026-12-01, the old Hard)
 *            or a path to any module with the same chooseDiscard / choosePlay
 *          defaults: new:hard  base:hard
 *
 * FAIR BY CONSTRUCTION
 *   - Games come in PAIRS. Both games of a pair use the same seed, so hand k
 *     has the same twelve cards, the same cut and the same dealer seat in both;
 *     only the two computers swap seats. Whatever luck the cards hold, each
 *     side gets it once. (After the first hand the scores differ, so play can
 *     differ, but the cards never do.)
 *   - The deal's randomness comes only from (seed, hand number), exactly as in
 *     js/local.js. Each computer has its own separate random stream, so a
 *     computer that draws more random numbers cannot change the cards.
 *   - A computer is handed only what its seat can see (publicView + its own
 *     privateView), built the same way js/local.js builds it.
 *   - `node tools/arena.js base:hard base:hard` must come out even: that is the
 *     check that the arena itself is fair.
 *
 * WHAT IT PRINTS
 *   win rate of A with a 95% interval (from the spread between pairs, so the
 *   pairing is credited), average point margin per game with its interval,
 *   each side's average pegging / hand / crib per deal as dealer and as
 *   non-dealer (complete hands only), and time per decision.
 *
 * Uses 2 worker threads by default (the laptop is shared: don't raise it).
 * ==========================================================================*/
"use strict";
const { Worker, isMainThread, parentPort, workerData } = require("worker_threads");
const path = require("path");
const S = require("../js/score.js");
const E = require("../js/engine.js");

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Cards and cuts: fixed by the seed, the hand and the kind of step (as js/local.js). */
const rngFor = (seed, hand, salt) =>
  mulberry32((seed ^ Math.imul(hand + 1, 0x9e3779b1) ^ Math.imul(salt, 0x85ebca6b)) >>> 0);
const SALT = { init: 1, cut: 2, next: 3 };

function loadPlayer(spec) {
  // "new:hard@worlds=16,board=0" sets js/ai-hard.js OPT values (one "new" side per run)
  const at = spec.indexOf("@");
  const settings = at < 0 ? "" : spec.slice(at + 1);
  const s = at < 0 ? spec : spec.slice(0, at);
  const i = s.lastIndexOf(":");
  const brain = i < 0 ? s : s.slice(0, i);
  const level = i < 0 ? "hard" : s.slice(i + 1);
  const file = brain === "new" ? path.join(__dirname, "..", "js", "ai.js")
    : brain === "base" ? path.join(__dirname, "..", "test", "baseline", "ai.js")
    : path.resolve(brain);
  if (settings) {
    const H = require(path.join(__dirname, "..", "js", "ai-hard.js"));
    for (const kv of settings.split(",")) { const [k, v] = kv.split("="); H.OPT[k] = Number(v); }
  }
  return { spec, level, ai: require(file) };
}

/** Everything a seat is entitled to know, and not one card more (same as js/local.js). */
function aiContext(st, seat, level) {
  const pub = E.publicView(st);
  const priv = E.privateView(st, st.uids[seat]);
  return {
    hand: priv.hand,
    seq: pub.pegSeq,
    seen: priv.hand.concat(priv.thrown).concat(pub.pegPlayed0, pub.pegPlayed1).concat(pub.starter == null ? [] : [pub.starter]),
    myScore: pub.scores[seat],
    oppScore: pub.scores[E.other(seat)],
    oppCards: seat === 0 ? pub.handSize1 : pub.handSize0,
    level,
    target: pub.target,
    fiveCard: pub.fiveCard,
    // public extras a stronger computer may use; the old one ignores them
    dealer: pub.dealer === seat,
    thrown: priv.thrown,
    starter: pub.starter,
    oppPlayed: seat === 0 ? pub.pegPlayed1 : pub.pegPlayed0,
    myPlayed: seat === 0 ? pub.pegPlayed0 : pub.pegPlayed1,
  };
}

const now = () => Number(process.hrtime.bigint()) / 1e6;

/**
 * One whole game. `seats` = the two players by seat. Returns the winner's seat,
 * the final scores, and per-seat tallies.
 */
function playGame(seats, seed, opts, leg) {
  let st = E.initGame([{ uid: "p0", name: "A" }, { uid: "p1", name: "B" }], rngFor(seed, -1, SALT.init), opts);
  if (opts.late) {
    // endgame study: both pegs start somewhere in the last stretch (same in both games of a pair)
    const r = rngFor(seed, -2, 5), lo = opts.target - 45;
    st.scores = [lo + Math.floor(r() * 40), lo + Math.floor(r() * 40)];
    st.prevScores = st.scores.slice();
  }
  // The computers' own coin flips: a different stream for each seat and each game
  // of the pair, so old-vs-old is a real statistical check and not a mirror image.
  const k = (leg | 0) * 97;
  const aiRng = [mulberry32((Math.imul(seed, 0x9e3779b1) + 11 + k) >>> 0), mulberry32((Math.imul(seed, 0x85ebca6b) + 23 + k) >>> 0)];
  // tally[seat]: [role 0 = dealer, 1 = non-dealer] -> { n, peg, hand, crib }; time: { n, ms, max }
  const tally = [0, 1].map(() => ({
    role: [{ n: 0, peg: 0, hand: 0, crib: 0 }, { n: 0, peg: 0, hand: 0, crib: 0 }],
    time: { n: 0, ms: 0, max: 0 },
  }));
  let peg = [0, 0];
  const clock = (seat, t0) => {
    const d = now() - t0, t = tally[seat].time;
    t.n++; t.ms += d; if (d > t.max) t.max = d;
  };

  for (let steps = 0; st.winner === null && steps < 8000; steps++) {
    let a, salt = 9;
    const before = st.scores;
    if (st.phase === "discard") {
      const seat = st.dealt[0].length ? 1 : 0;
      const pub = E.publicView(st);
      const hand = E.privateView(st, st.uids[seat]).hand;
      const t0 = now();
      const pick = seats[seat].ai.chooseDiscard(hand, pub.dealer === seat, seats[seat].level, aiRng[seat],
        { myScore: pub.scores[seat], oppScore: pub.scores[1 - seat], target: pub.target, fiveCard: pub.fiveCard });
      clock(seat, t0);
      a = { type: "discard", by: st.uids[seat], cards: pick.cards };
    } else if (st.phase === "cut") {
      a = { type: "cut", by: st.uids[E.other(st.dealer)] }; salt = SALT.cut;
    } else if (st.phase === "pegging") {
      const seat = st.peg.turn;
      const ctx = aiContext(st, seat, seats[seat].level);
      const forced = E.legalPlays(st, seat).length < 2;
      const t0 = now();
      const choice = seats[seat].ai.choosePlay(ctx, aiRng[seat]);
      if (!forced) clock(seat, t0);
      a = { type: "play", by: st.uids[seat], card: choice.card };
    } else {
      if (st.show.step === 2) {
        // the hand is complete: bank its numbers (nominal, before any 121 cap)
        for (const p of [0, 1]) {
          const r = tally[p].role[st.dealer === p ? 0 : 1];
          r.n++; r.peg += peg[p];
          r.hand += S.handValue(st.dealt[p], st.starter, false);
          if (st.dealer === p) r.crib += S.handValue(st.crib, st.starter, true);
        }
        peg = [0, 0];
      }
      a = { type: "next", by: st.uids[0] }; salt = SALT.next;
    }
    const wasPegging = st.phase === "pegging" || st.phase === "cut";
    const r = E.applyAction(st, a, rngFor(seed, st.handNumber, salt));
    if (!r.ok) throw new Error(`illegal move by ${a.by} (${a.type}): ${r.error}`);
    st = r.state;
    if (wasPegging) {
      peg[0] += st.scores[0] - before[0];
      peg[1] += st.scores[1] - before[1];
      // the engine counts the non-dealer's hand in the same step that ends the play
      if (st.phase === "show") peg[st.show.who] -= st.show.points;
    }
  }
  if (st.winner === null) throw new Error("game did not finish");
  return { winner: st.winner, scores: st.scores, hands: st.handNumber, skunk: st.skunk, tally };
}

// ------------------------------------------------------------------ worker
function runShard(d) {
  const A = loadPlayer(d.a), B = loadPlayer(d.b);
  const out = [];
  const agg = { A: blankAgg(), B: blankAgg() };
  for (let i = d.first; i < d.pairs; i += d.step) {
    const seed = (d.seed * 1000003 + i * 7919) >>> 0;
    const g1 = playGame([A, B], seed, d.opts, 0);  // A in seat 0
    const g2 = playGame([B, A], seed, d.opts, 1);  // A in seat 1
    out.push([
      (g1.winner === 0 ? 1 : 0) + (g2.winner === 1 ? 1 : 0),
      (g1.scores[0] - g1.scores[1]) + (g2.scores[1] - g2.scores[0]),
      g1.hands + g2.hands,
      (g1.winner === 0 ? g1.skunk > 0 : 0) + (g2.winner === 1 ? g2.skunk > 0 : 0),
      (g1.winner === 1 ? g1.skunk > 0 : 0) + (g2.winner === 0 ? g2.skunk > 0 : 0),
    ]);
    addAgg(agg.A, g1.tally[0]); addAgg(agg.A, g2.tally[1]);
    addAgg(agg.B, g1.tally[1]); addAgg(agg.B, g2.tally[0]);
  }
  return { out, agg };
}
function blankAgg() {
  return { role: [{ n: 0, peg: 0, hand: 0, crib: 0 }, { n: 0, peg: 0, hand: 0, crib: 0 }], time: { n: 0, ms: 0, max: 0 } };
}
function addAgg(to, from) {
  for (const k of [0, 1]) for (const f of ["n", "peg", "hand", "crib"]) to.role[k][f] += from.role[k][f];
  to.time.n += from.time.n; to.time.ms += from.time.ms; to.time.max = Math.max(to.time.max, from.time.max);
}

if (!isMainThread) {
  parentPort.postMessage(runShard(workerData));
} else if (require.main === module) {
  main();
}

// -------------------------------------------------------------------- main
function main() {
  const argv = process.argv.slice(2);
  const flag = (name, dflt) => {
    const i = argv.indexOf("--" + name);
    if (i < 0) return dflt;
    const v = argv[i + 1]; argv.splice(i, 2); return v;
  };
  const has = (name) => { const i = argv.indexOf("--" + name); if (i < 0) return false; argv.splice(i, 1); return true; };
  const pairs = Number(flag("pairs", 2000));
  const seed = Number(flag("seed", 1));
  const workers = Math.max(1, Math.min(2, Number(flag("workers", 2))));
  const target = Number(flag("target", 121));
  const five = has("five"), json = has("json"), late = has("late");
  const a = argv[0] || "new:hard", b = argv[1] || "base:hard";
  const opts = { target, fiveCard: five, late };

  const t0 = Date.now();
  const jobs = [];
  for (let w = 0; w < workers; w++) {
    jobs.push(new Promise((resolve, reject) => {
      const wk = new Worker(__filename, { workerData: { a, b, seed, first: w, step: workers, pairs, opts } });
      wk.once("message", resolve); wk.once("error", reject);
    }));
  }
  Promise.all(jobs).then((parts) => {
    const rows = [].concat(...parts.map((p) => p.out));
    const agg = { A: blankAgg(), B: blankAgg() };
    for (const p of parts) { addAgg(agg.A, p.agg.A); addAgg(agg.B, p.agg.B); }
    const n = rows.length, games = 2 * n;
    const stat = (f) => {
      let s = 0, ss = 0;
      for (const r of rows) { const x = f(r); s += x; ss += x * x; }
      const mean = s / n, sd = Math.sqrt(Math.max(0, ss / n - mean * mean) * n / (n - 1));
      return { mean, half: 1.96 * sd / Math.sqrt(n) };
    };
    const win = stat((r) => r[0] / 2), margin = stat((r) => r[1] / 2);
    const hands = rows.reduce((s, r) => s + r[2], 0) / games;
    const skA = rows.reduce((s, r) => s + r[3], 0), skB = rows.reduce((s, r) => s + r[4], 0);
    const secs = (Date.now() - t0) / 1000;
    const res = {
      a: late ? a + " (late)" : a, b, pairs: n, games, seed, target, fiveCard: five,
      winRateA: +win.mean.toFixed(4), winHalf95: +win.half.toFixed(4),
      marginA: +margin.mean.toFixed(2), marginHalf95: +margin.half.toFixed(2),
      handsPerGame: +hands.toFixed(2), skunksByA: skA, skunksByB: skB, seconds: +secs.toFixed(0),
      perDeal: { A: perDeal(agg.A), B: perDeal(agg.B) },
      msPerDecision: { A: timing(agg.A), B: timing(agg.B) },
    };
    if (json) { console.log(JSON.stringify(res)); return; }
    const pc = (x) => (x * 100).toFixed(1);
    console.log(`\n  ${a}  vs  ${b}   (${games} games = ${n} mirrored pairs, seed ${seed}${target !== 121 ? ", to " + target : ""}${five ? ", five-card" : ""})`);
    console.log(`  ${a} wins ${pc(win.mean)}%   95% interval ${pc(win.mean - win.half)} to ${pc(win.mean + win.half)}`);
    console.log(`  point margin per game ${margin.mean >= 0 ? "+" : ""}${margin.mean.toFixed(2)}   95% interval ${(margin.mean - margin.half).toFixed(2)} to ${(margin.mean + margin.half).toFixed(2)}`);
    console.log(`  ${hands.toFixed(2)} hands per game; skunks won: ${a} ${skA}, ${b} ${skB}`);
    for (const [who, name] of [["A", a], ["B", b]]) {
      const d = res.perDeal[who], t = res.msPerDecision[who];
      console.log(`  ${name.padEnd(12)} dealer: peg ${d.dealer.peg} hand ${d.dealer.hand} crib ${d.dealer.crib} = ${d.dealer.total}` +
        `   non-dealer: peg ${d.pone.peg} hand ${d.pone.hand} = ${d.pone.total}   | ${t.avg} ms/decision, worst ${t.max} ms`);
    }
    console.log(`  (${secs.toFixed(0)} s, ${workers} workers)\n`);
  }).catch((e) => { console.error(e); process.exit(1); });
}
function perDeal(g) {
  const f = (r, withCrib) => {
    const n = r.n || 1;
    const o = { peg: +(r.peg / n).toFixed(2), hand: +(r.hand / n).toFixed(2) };
    if (withCrib) o.crib = +(r.crib / n).toFixed(2);
    o.total = +((r.peg + r.hand + (withCrib ? r.crib : 0)) / n).toFixed(2);
    return o;
  };
  return { dealer: f(g.role[0], true), pone: f(g.role[1], false) };
}
function timing(g) {
  return { avg: +(g.time.ms / (g.time.n || 1)).toFixed(2), max: +g.time.max.toFixed(1), n: g.time.n };
}

module.exports = { playGame, loadPlayer, aiContext, mulberry32, rngFor };
