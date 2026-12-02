/* ============================================================================
 * ai-hard.js — an EXPERIMENTAL Hard brain (2026-12). NOT loaded by the page
 * (index.html has no script tag for it) and switched off in OPT below: in the
 * arena it measured no better than the old Hard (docs/ai-strength.md). Kept so
 * the next attempt starts from it: node tools/arena.js new:hard@disc=1,peg=1 base:hard
 *
 * FAIR: like ai.js, every function here is handed only what a player in that
 * seat can see — its own cards, the starter, the cards played (and who played
 * them, which is on the table for all to see), and the score.
 *
 * WHAT IT DOES. Hard no longer plays for points; it plays for the GAME.
 *
 *   the board     js/ai-data.js carries a table: the chance the non-dealer wins
 *                 from every pair of scores at the start of a deal (measured
 *                 from tens of thousands of self-played hands, then worked
 *                 backwards from 121). Every decision below is "which choice
 *                 leaves me the best chance on that table".
 *
 *   the discard   all 15 keeps × all 46 cuts, exact. The crib is not one
 *                 average number any more: for each throw it works out the
 *                 whole spread of crib scores, from how often a sensible
 *                 opponent throws each pair (separate tables for dealer and
 *                 non-dealer) with the cards it can see removed from the deck.
 *                 Then it follows the count in order — heels, pegging,
 *                 non-dealer's hand, dealer's hand, crib — and takes the throw
 *                 with the best chance of winning.
 *
 *   the play      it imagines the opponent's hand many times over. Not at
 *                 random: each imagined hand is six cards dealt from what it
 *                 can't see, thrown the way a good player throws, and kept only
 *                 if it fits what the opponent has shown (the cards they
 *                 played, and every "go": a go at 24 means every card left is
 *                 an 8 or more). For each imagined hand it plays the pegging
 *                 out to the end, both sides at their best, counts the hands
 *                 and crib of that imagined deal, and reads the board table.
 *
 * NOT covered here (ai.js keeps the older method for these): five-card
 * cribbage, and any caller that doesn't pass the public extras.
 * ==========================================================================*/

(function (root, factory) {
  let data = null;
  if (typeof require === "function") { try { data = require("./ai-data.js"); } catch (e) { data = null; } }
  else data = root.AIData || null;
  const api = factory(data);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof root !== "undefined") root.AIHard = api;
})(typeof self !== "undefined" ? self : this, function (DATA) {
  "use strict";

  // Settings. The page uses these as they stand; tools/arena.js can change
  // them on its own private copy to measure what each one is worth.
  const OPT = {
    worlds: 32,      // imagined opponent hands per pegging decision
    tau: 0.35,       // how exactly the imagined opponent throws (points; 0 = always its best throw)
    board: true,     // play for the win table (false = play for points, as the old Hard did)
    infer: true,     // imagined hands must fit the opponent's throw habits and their "go"s
    beta: 0,         // how strongly the opponent's own plays reshape the imagined hands (0 = not at all)
    tie: 0.0005,     // choices this close in winning chance are picked between at random
    // OFF: measured 2026-12-01, no gain over the old Hard (docs/ai-strength.md).
    // tools/arena.js turns them on with  new:hard@disc=1,peg=1
    disc: 0,         // ai.js uses this file for Hard's discard (0 = the older method)
    peg: 0,          // ai.js uses this file for Hard's pegging (0 = the older method)
  };

  // ------------------------------------------------------------ fast scoring
  // Fifteens, pairs and runs depend only on ranks. T5[key*13 + r] is that part
  // of the score for a four-card hand (key = which of the 1,820 rank
  // combinations) cut with rank r. Flushes and nobs are added from the suits.
  let IDX4 = null, T5 = null, E4 = null;
  const RK = new Int8Array(52), SU = new Int8Array(52), VL = new Int8Array(52);
  for (let c = 0; c < 52; c++) { RK[c] = c % 13; SU[c] = (c / 13) | 0; VL[c] = Math.min(RK[c] + 1, 10); }
  const JACK = 10;

  function rankScore(r, n) {            // r: 0-based ranks, n cards
    let p = 0;
    for (let m = 1; m < 1 << n; m++) {
      let s = 0;
      for (let i = 0; i < n; i++) if (m & (1 << i)) s += r[i] < 9 ? r[i] + 1 : 10;
      if (s === 15) p += 2;
    }
    const cnt = new Int8Array(14);
    for (let i = 0; i < n; i++) cnt[r[i]]++;
    let len = 0, mult = 1;
    for (let k = 0; k <= 13; k++) {
      if (k < 13 && cnt[k] > 1) p += cnt[k] * (cnt[k] - 1);
      if (k < 13 && cnt[k] > 0) { len++; mult *= cnt[k]; }
      else { if (len >= 3) p += len * mult; len = 0; mult = 1; }
    }
    return p;
  }

  function init() {
    if (T5) return;
    IDX4 = new Int16Array(13 * 13 * 13 * 13).fill(-1);
    const list = [];
    for (let a = 0; a < 13; a++) for (let b = a; b < 13; b++) for (let c = b; c < 13; c++) for (let d = c; d < 13; d++) {
      IDX4[a + 13 * b + 169 * c + 2197 * d] = list.length;
      list.push([a, b, c, d]);
    }
    T5 = new Uint8Array(list.length * 13);
    E4 = new Uint16Array(list.length);
    for (let k = 0; k < list.length; k++) {
      const h = list[k];
      for (let r = 0; r < 13; r++) {
        const v = rankScore([h[0], h[1], h[2], h[3], r], 5);
        T5[k * 13 + r] = v;
        E4[k] += 4 * v;
      }
    }
  }

  /** Key of four cards (any order). */
  function keyOf(a, b, c, d) {
    let w = RK[a], x = RK[b], y = RK[c], z = RK[d], t;
    if (w > x) { t = w; w = x; x = t; }
    if (y > z) { t = y; y = z; z = t; }
    if (w > y) { t = w; w = y; y = t; }
    if (x > z) { t = x; x = z; z = t; }
    if (x > y) { t = x; x = y; y = t; }
    return IDX4[w + 13 * x + 169 * y + 2197 * z];
  }
  function keyOfRanks(w, x, y, z) {
    let t;
    if (w > x) { t = w; w = x; x = t; }
    if (y > z) { t = y; y = z; z = t; }
    if (w > y) { t = w; w = y; y = t; }
    if (x > z) { t = x; x = z; z = t; }
    if (x > y) { t = x; x = y; y = t; }
    return IDX4[w + 13 * x + 169 * y + 2197 * z];
  }

  /** A four-card hand (or crib) with its starter: the same number as Score.handValue. */
  function score5(a, b, c, d, st, isCrib) {
    let p = T5[keyOf(a, b, c, d) * 13 + RK[st]];
    const s0 = SU[a], ss = SU[st];
    if (SU[b] === s0 && SU[c] === s0 && SU[d] === s0) { if (ss === s0) p += 5; else if (!isCrib) p += 4; }
    if (RK[a] === JACK && SU[a] === ss) p++;
    if (RK[b] === JACK && SU[b] === ss) p++;
    if (RK[c] === JACK && SU[c] === ss) p++;
    if (RK[d] === JACK && SU[d] === ss) p++;
    return p;
  }

  // ------------------------------------------------------------------ data
  let D = null;        // decoded tables
  function setData(raw) {
    D = null;
    if (!raw) return;
    init();
    const f32 = (a) => Float32Array.from(a);
    D = { crD: f32(raw.crD), crP: f32(raw.crP), ptD: raw.ptD ? f32(raw.ptD) : null, ptP: raw.ptP ? f32(raw.ptP) : null };
    if (raw.peg && raw.ohP && raw.ohD && raw.w) {
      // pegging outcomes, most common first; the rarest 0.5% are dropped (speed) and the rest rescaled
      let n = raw.peg.length / 3, cum = 0, keep = 0;
      for (let i = 0; i < n; i++) { cum += raw.peg[3 * i + 2]; keep = i + 1; if (cum >= 0.995) break; }
      n = keep;
      D.pegP = new Int8Array(n); D.pegD = new Int8Array(n); D.pegW = new Float64Array(n);
      for (let i = 0; i < n; i++) { D.pegP[i] = raw.peg[3 * i]; D.pegD[i] = raw.peg[3 * i + 1]; D.pegW[i] = raw.peg[3 * i + 2] / cum; }
      D.ohP = Float64Array.from(raw.ohP); D.ohD = Float64Array.from(raw.ohD);
      // Wp[a*122 + b]: chance the NON-DEALER wins needing a, the dealer needing b, as a deal starts.
      const W = new Float32Array(122 * 122);
      let bytes;
      if (typeof raw.w === "string") {
        if (typeof atob === "function") { const s = atob(raw.w); bytes = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i); }
        else bytes = new Uint8Array(Buffer.from(raw.w, "base64"));
        for (let a = 1; a <= 121; a++) for (let b = 1; b <= 121; b++) {
          const i = 2 * ((a - 1) * 121 + (b - 1));
          W[a * 122 + b] = (bytes[i] | (bytes[i + 1] << 8)) / 65535;
        }
      } else {
        for (let a = 1; a <= 121; a++) for (let b = 1; b <= 121; b++) W[a * 122 + b] = raw.w[(a - 1) * 121 + (b - 1)];
      }
      D.W = W;
      // The opponent's own hand, folded into the table once (see winChance).
      //   GD[a][b]: I deal. They need b before counting their hand, I will need a when the next deal starts.
      //   GP[a][b]: they deal. I will need a when the next deal starts, they need b before counting their hand.
      const GD = new Float32Array(122 * 122), GP = new Float32Array(122 * 122), cumP = new Float64Array(123);
      for (let b = 1; b <= 122; b++) cumP[b] = cumP[b - 1] + (b - 1 < 30 ? D.ohP[b - 1] : 0);
      for (let a = 1; a <= 121; a++) for (let b = 1; b <= 121; b++) {
        let gd = 0, gp = 0;
        for (let h = 0; h < 30 && h < b; h++) {
          gd += D.ohP[h] * W[a * 122 + (b - h)];
          gp += D.ohD[h] * (1 - W[(b - h) * 122 + a]);
        }
        GD[a * 122 + b] = gd; GP[a * 122 + b] = gp;
      }
      D.GD = GD; D.GP = GP; D.cumP = cumP;
    }
  }
  setData(DATA);

  // ------------------------------------------------- how a good player throws
  // The 15 ways to pick two of six (indices into the six, sorted by rank).
  const TH_I = [], TH_J = [], KEEP = [];
  for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) {
    TH_I.push(i); TH_J.push(j);
    const k = []; for (let m = 0; m < 6; m++) if (m !== i && m !== j) k.push(m);
    KEEP.push(k);
  }
  const mvals = new Float64Array(15), msc = new Int8Array(4);

  /**
   * The throw a sound player makes from these six: best average hand over the
   * cuts it can't see, plus (its crib) or minus (yours) what the two thrown
   * cards are worth in a crib. Returns 0..14, an index into TH_I/TH_J/KEEP.
   * `six` must be sorted by rank. tau > 0 lets it stray among near-best throws.
   */
  function modelThrow(six, isDealer, tau, rng) {
    const cr = isDealer ? D.crD : D.crP, sign = isDealer ? 1 : -1;
    msc[0] = msc[1] = msc[2] = msc[3] = 0;
    for (let m = 0; m < 6; m++) msc[SU[six[m]]]++;
    const flushy = msc[0] >= 4 || msc[1] >= 4 || msc[2] >= 4 || msc[3] >= 4;
    const r0 = RK[six[0]], r1 = RK[six[1]], r2 = RK[six[2]], r3 = RK[six[3]], r4 = RK[six[4]], r5 = RK[six[5]];
    let best = -1e9, bi = 0;
    for (let p = 0; p < 15; p++) {
      const k = KEEP[p], a = six[k[0]], b = six[k[1]], c = six[k[2]], d = six[k[3]];
      const key = IDX4[RK[a] + 13 * RK[b] + 169 * RK[c] + 2197 * RK[d]] * 13;
      let v = (E4[key / 13] - T5[key + r0] - T5[key + r1] - T5[key + r2] - T5[key + r3] - T5[key + r4] - T5[key + r5]) / 46;
      if (flushy) { const s0 = SU[a]; if (SU[b] === s0 && SU[c] === s0 && SU[d] === s0) v += 4 + (13 - msc[s0]) / 46; }
      if (RK[a] === JACK) v += (13 - msc[SU[a]]) / 46;
      if (RK[b] === JACK) v += (13 - msc[SU[b]]) / 46;
      if (RK[c] === JACK) v += (13 - msc[SU[c]]) / 46;
      if (RK[d] === JACK) v += (13 - msc[SU[d]]) / 46;
      const i = six[TH_I[p]], j = six[TH_J[p]];
      v += sign * cr[(RK[i] * 13 + RK[j]) * 2 + (SU[i] === SU[j] ? 1 : 0)];
      mvals[p] = v;
      if (v > best) { best = v; bi = p; }
    }
    if (!(tau > 0)) return bi;
    let tot = 0;
    for (let p = 0; p < 15; p++) { const w = Math.exp((mvals[p] - best) / tau); mvals[p] = w; tot += w; }
    let u = rng() * tot;
    for (let p = 0; p < 15; p++) { u -= mvals[p]; if (u <= 0) return p; }
    return bi;
  }

  // -------------------------------------------------------------- the discard
  const byRank = (a, b) => RK[a] - RK[b] || a - b;
  const OPP_J_NOBS = 0.245;   // a jack the opponent throws matches the cut's suit about one time in four

  /**
   * Every way to break up six cards, each with its exact average hand, its
   * expected crib, and (when the scores are given and the board table is
   * loaded) the chance of winning the game it leaves.
   *
   * @param {number[]} hand6
   * @param {boolean}  isDealer
   * @param {{myScore:number, oppScore:number, target?:number}} [pos]
   * @returns {Array|null} null when it can't (no tables loaded, not six cards)
   */
  function analyse(hand6, isDealer, pos) {
    if (!D || !D.ptD || hand6.length !== 6) return null;
    const rest = [];
    const mine = new Uint8Array(52);
    for (const c of hand6) mine[c] = 1;
    for (let c = 0; c < 52; c++) if (!mine[c]) rest.push(c);
    const nR = new Int8Array(13), nS = new Int8Array(4);
    for (const c of hand6) { nR[RK[c]]++; nS[SU[c]]++; }

    // How likely the opponent is to throw each pair of ranks, given the cards I hold.
    const pt = isDealer ? D.ptP : D.ptD;
    const oi = [], oj = [], ow = [];
    let tot = 0;
    for (let i = 0; i < 13; i++) for (let j = i; j < 13; j++) {
      const p = pt[i * 13 + j];
      if (!(p > 0)) continue;
      const f = i === j ? (4 - nR[i]) * (3 - nR[i]) / 12 : (4 - nR[i]) * (4 - nR[j]) / 16;
      if (f <= 0) continue;
      oi.push(i); oj.push(j); ow.push(p * f); tot += p * f;
    }
    for (let k = 0; k < ow.length; k++) ow[k] /= tot;
    const cr = isDealer ? D.crD : D.crP;

    const useBoard = !!(pos && D.W && OPT.board);
    const out = [];
    const hs = new Uint8Array(46);
    const cp = useBoard ? new Float64Array(13 * 32) : null;   // crib score spread, by rank of the cut
    const cnt = new Int8Array(13);

    for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) {
      const ta = hand6[i], tb = hand6[j];
      const keep = hand6.filter((c, k) => k !== i && k !== j);
      const key = keyOf(keep[0], keep[1], keep[2], keep[3]) * 13;
      const s0 = SU[keep[0]];
      const flush = SU[keep[1]] === s0 && SU[keep[2]] === s0 && SU[keep[3]] === s0;

      // the hand: exact over the 46 cuts
      let total = 0, min = 99, max = -1;
      for (let q = 0; q < 46; q++) {
        const st = rest[q], ss = SU[st];
        let v = T5[key + RK[st]];
        if (flush) v += ss === s0 ? 5 : 4;
        for (let m = 0; m < 4; m++) if (RK[keep[m]] === JACK && SU[keep[m]] === ss) v++;
        hs[q] = v; total += v;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      const expected = total / 46;

      // the crib: every pair the opponent might add, every rank that might be cut
      if (cp) cp.fill(0);
      const ra = RK[ta], rb = RK[tb];
      let crib = 0;
      for (let k = 0; k < ow.length; k++) {
        const a = oi[k], b = oj[k], w = ow[k];
        const ck = keyOfRanks(ra, rb, a, b) * 13;
        const jacks = (a === JACK ? 1 : 0) + (b === JACK ? 1 : 0);
        let sum = 0, n = 0;
        for (let r = 0; r < 13; r++) {
          const c = 4 - nR[r] - (r === a ? 1 : 0) - (r === b ? 1 : 0);
          if (c <= 0) { cnt[r] = 0; continue; }
          cnt[r] = c; n += c; sum += c * T5[ck + r];
        }
        crib += w * (sum / n + jacks * OPP_J_NOBS);
        if (cp) {
          for (let r = 0; r < 13; r++) {
            const v = T5[ck + r], base = r * 32 + v;
            if (jacks === 0) cp[base] += w;
            else if (jacks === 1) { cp[base] += w * (1 - OPP_J_NOBS); cp[base + 1] += w * OPP_J_NOBS; }
            else { const q = OPP_J_NOBS; cp[base] += w * (1 - q) * (1 - q); cp[base + 1] += w * 2 * q * (1 - q); cp[base + 2] += w * q * q; }
          }
        }
      }
      // my own thrown jacks (his nobs in the crib), and the rare five-card crib flush
      if (ra === JACK) crib += (13 - nS[SU[ta]]) / 46;
      if (rb === JACK) crib += (13 - nS[SU[tb]]) / 46;
      const lo = Math.min(ra, rb), hi = Math.max(ra, rb);
      if (SU[ta] === SU[tb]) crib += cr[(lo * 13 + hi) * 2 + 1] - cr[(lo * 13 + hi) * 2];

      const o = {
        keep, throw: [ta, tb],
        expected: +expected.toFixed(2), crib: +crib.toFixed(2), min, max,
        rawKeep: T5_noStarter(keep),
        value: +(expected + (isDealer ? crib : -crib)).toFixed(3),
      };
      if (useBoard) o.win = winChance(pos, isDealer, rest, hs, cp, ta, tb);
      out.push(o);
    }
    return out;
  }

  /** A kept hand counted with no starter (what a beginner sees). */
  function T5_noStarter(keep) {
    const r = keep.map((c) => RK[c]);
    let p = rankScore(r, 4);
    const s0 = SU[keep[0]];
    if (keep.every((c) => SU[c] === s0)) p += 4;
    return p;
  }

  /**
   * The chance of winning the game after this throw. Follows the count in its
   * real order: his heels, the pegging (how much each side pegs is taken from
   * the measured spread, not from these cards), the non-dealer's hand, the
   * dealer's hand and crib, and then the board table for the next deal.
   */
  function winChance(pos, isDealer, rest, hs, cp, ta, tb) {
    const target = pos.target || 121;
    const x = target - pos.myScore, y = target - pos.oppScore;
    if (x <= 0) return 1;
    if (y <= 0) return 0;
    const W = D.W, GD = D.GD, GP = D.GP, cumP = D.cumP;
    const pegP = D.pegP, pegD = D.pegD, pegW = D.pegW, nc = pegW.length;
    const ja = RK[ta] === JACK ? SU[ta] : -1, jb = RK[tb] === JACK ? SU[tb] : -1;
    let total = 0;
    for (let q = 0; q < 46; q++) {
      const st = rest[q], h = hs[q], heels = RK[st] === JACK ? 2 : 0;
      const shift = (SU[st] === ja ? 1 : 0) + (SU[st] === jb ? 1 : 0);   // my thrown jack is nobs in the crib
      const off = RK[st] * 32;
      let hi = 31; while (hi > 0 && cp[off + hi] === 0) hi--;
      let acc = 0;
      if (!isDealer) {
        const y1 = y - heels;
        if (y1 <= 0) continue;                       // the dealer turns a jack and is out
        for (let c = 0; c < nc; c++) {
          const pp = pegP[c], dp = pegD[c];
          let v;
          if (pp >= x) v = dp >= y1 ? 0.5 : 1;
          else if (dp >= y1) v = 0;
          else {
            const x1 = x - pp, y2 = y1 - dp;
            if (h >= x1) v = 1;
            else {
              const a = (x1 - h) * 122;
              v = 0;
              for (let k = 0; k <= hi; k++) {
                const b = y2 - k - shift;
                if (b <= 0) break;
                v += cp[off + k] * GP[a + b];
              }
            }
          }
          acc += pegW[c] * v;
        }
      } else {
        const x1 = x - heels;
        if (x1 <= 0) { total += 1; continue; }
        for (let c = 0; c < nc; c++) {
          const pp = pegP[c], dp = pegD[c];
          let v;
          if (dp >= x1) v = pp >= y ? 0.5 : 1;
          else if (pp >= y) v = 0;
          else {
            const x2 = x1 - dp, y2 = y - pp, base = x2 - h - shift;
            v = 0;
            for (let k = 0; k <= hi; k++) {
              const a = base - k;
              v += cp[off + k] * (a <= 0 ? cumP[y2] : GD[a * 122 + y2]);
            }
          }
          acc += pegW[c] * v;
        }
      }
      total += acc;
    }
    return total / 46;
  }

  // ---------------------------------------------------------------- the play
  /** Points for the last card of a play, from ranks 1..13 `r[0..n)` and the count after it. */
  function pegPts(r, n, count) {
    const p = count === 15 || count === 31 ? 2 : 0;
    const last = r[n - 1];
    let same = 1;
    for (let i = n - 2; i >= 0 && r[i] === last; i--) same++;
    if (same >= 2) return p + same * (same - 1);
    for (let len = n; len >= 3; len--) {
      let mn = 99, mx = 0, mask = 0, dup = false;
      for (let i = n - len; i < n; i++) {
        const x = r[i];
        if (mask & (1 << x)) { dup = true; break; }
        mask |= 1 << x;
        if (x < mn) mn = x;
        if (x > mx) mx = x;
      }
      if (!dup && mx - mn === len - 1) return p + len;
    }
    return p;
  }

  /**
   * What the opponent's "go"s say about the cards they still hold. Replays the
   * cards on the table in order (who led, who followed, who could not), and
   * returns the least a hidden card can count: a go at 24 means 8 or more.
   * Everything used here is face up on the table.
   */
  function goBound(ctx, moves) {
    const me = ctx.myPlayed, op = ctx.oppPlayed;
    let im = 0, io = 0, count = 0, minV = 1, run = [];
    let turn = ctx.dealer ? 1 : 0;            // 0 = me, 1 = opponent; the non-dealer leads
    let last = -1, guard = 0;
    while ((im < me.length || io < op.length) && guard++ < 40) {
      const c = turn === 0 ? (im < me.length ? me[im] : -1) : (io < op.length ? op[io] : -1);
      let who = -1;
      if (c >= 0 && count + VL[c] <= 31) who = turn;
      else {
        if (turn === 1 && count > 0) minV = Math.max(minV, 32 - count);
        const o = 1 - turn;
        const c2 = o === 0 ? (im < me.length ? me[im] : -1) : (io < op.length ? op[io] : -1);
        if (c2 >= 0 && count + VL[c2] <= 31) who = o;
        else {
          if (o === 1 && count > 0) minV = Math.max(minV, 32 - count);
          if (count === 0) break;             // can't happen with a real history
          count = 0; run = []; turn = last < 0 ? turn : 1 - last;
          continue;
        }
      }
      // each card the opponent chose, with the count it chose it at (for the policy check in play)
      if (who === 1 && moves) moves.push({ j: io, run: run.slice(), count });
      const card = who === 0 ? me[im++] : op[io++];
      count += VL[card]; last = who; run.push(RK[card] + 1);
      if (count === 31) { count = 0; run = []; }
      turn = 1 - who;
    }
    // Now: if I played last and the count is still running, they could not follow.
    const seq = ctx.seq;
    if (seq.length && last === 0) {
      let cnt = 0; for (const c of seq) cnt += VL[c];
      minV = Math.max(minV, 32 - cnt);
    }
    return minV;
  }

  // search state for one imagined deal
  const MR = new Int8Array(4), OR = new Int8Array(4), SEQ = new Int8Array(16), PR = new Int8Array(16);
  let X = 0, Y = 0, L_dealer = false, L_h = 0, L_ho = 0, L_cr = 0, L_board = false;

  function canPlay(cards, mask, count) {
    for (let i = 0; i < 4; i++) if (mask & (1 << i)) { const r = cards[i]; if (count + (r < 10 ? r : 10) <= 31) return true; }
    return false;
  }

  /** The play is over: count the hands in order and read the board. gm, go = points pegged from here. */
  function leaf(gm, go) {
    if (!L_board) return 0.5 + (gm - go) / 120;
    const x = X - gm, y = Y - go;
    if (!L_dealer) {
      if (L_h >= x) return 1;
      const t = L_ho + L_cr;
      if (t >= y) return 0;
      return 1 - D.W[(y - t) * 122 + (x - L_h)];
    }
    if (L_ho >= y) return 0;
    const s = L_h + L_cr;
    if (s >= x) return 1;
    return D.W[(x - s) * 122 + (y - L_ho)];
  }

  function node(turn, mm, om, n, count, gm, go, alpha, beta) {
    const cards = turn === 0 ? MR : OR, mask = turn === 0 ? mm : om;
    let best = turn === 0 ? -1 : 2, seen = 0;
    for (let i = 0; i < 4; i++) {
      if (!(mask & (1 << i))) continue;
      const r = cards[i], v = r < 10 ? r : 10;
      if (count + v > 31 || (seen & (1 << r))) continue;
      seen |= 1 << r;
      SEQ[n] = r;
      const gain = pegPts(SEQ, n + 1, count + v);
      const val = turn === 0
        ? after(0, mm ^ (1 << i), om, n + 1, count + v, gm + gain, go, alpha, beta)
        : after(1, mm, om ^ (1 << i), n + 1, count + v, gm, go + gain, alpha, beta);
      if (turn === 0) { if (val > best) best = val; if (best > alpha) alpha = best; }
      else { if (val < best) best = val; if (best < beta) beta = best; }
      if (alpha >= beta) break;
    }
    return best;
  }

  /** After `last` has played: the engine's advancePeg, as a value. */
  function after(last, mm, om, n, count, gm, go, alpha, beta) {
    if (gm >= X) return 1;
    if (go >= Y) return 0;
    if (count !== 31) {
      if (last === 0 ? canPlay(OR, om, count) : canPlay(MR, mm, count)) return node(1 - last, mm, om, n, count, gm, go, alpha, beta);
      if (last === 0 ? canPlay(MR, mm, count) : canPlay(OR, om, count)) return node(last, mm, om, n, count, gm, go, alpha, beta);
      if (last === 0) { gm++; if (gm >= X) return 1; } else { go++; if (go >= Y) return 0; }
    }
    if (!mm && !om) return leaf(gm, go);
    let t = 1 - last;
    if (!(t === 0 ? mm : om)) t = last;
    return node(t, mm, om, 0, 0, gm, go, alpha, beta);
  }

  /**
   * Choose a card to peg with. `ctx` is ai.js's context plus the public extras
   * { dealer, thrown, starter, oppPlayed, myPlayed }. Returns null when it
   * can't decide here (ai.js then uses the older search).
   */
  function play(ctx, legal, rng) {
    if (!D || ctx.fiveCard || ctx.starter == null || !ctx.thrown || ctx.thrown.length !== 2 ||
        !ctx.oppPlayed || !ctx.myPlayed || typeof ctx.dealer !== "boolean") return null;
    const kept = ctx.hand.concat(ctx.myPlayed);
    if (kept.length !== 4 || ctx.oppPlayed.length + ctx.oppCards !== 4) return null;
    const target = ctx.target || 121, st = ctx.starter;
    X = target - ctx.myScore; Y = target - ctx.oppScore;
    L_dealer = ctx.dealer; L_board = !!(D.W && OPT.board);
    L_h = score5(kept[0], kept[1], kept[2], kept[3], st, false);
    const k = ctx.oppCards, shown = ctx.oppPlayed, nShown = shown.length;
    const moves = [];
    const minV = OPT.infer ? goBound(ctx, moves) : 1;
    const beta = OPT.beta;

    const known = new Uint8Array(52);
    for (const c of kept) known[c] = 1;
    for (const c of ctx.thrown) known[c] = 1;
    for (const c of shown) known[c] = 1;
    known[st] = 1;
    const pool = [];
    for (let c = 0; c < 52; c++) if (!known[c]) pool.push(c);
    const np = pool.length;

    // my cards and the count so far
    const hand = ctx.hand, nm = hand.length;
    for (let i = 0; i < nm; i++) MR[i] = RK[hand[i]] + 1;
    const mmAll = (1 << nm) - 1;
    const n0 = ctx.seq.length;
    let count0 = 0;
    for (let i = 0; i < n0; i++) { SEQ[i] = RK[ctx.seq[i]] + 1; count0 += VL[ctx.seq[i]]; }

    // one candidate per rank (two cards of a rank peg the same)
    const cand = [], candIdx = [], gains = [];
    for (let i = 0; i < nm; i++) {
      const c = hand[i];
      if (count0 + VL[c] > 31 || cand.some((d) => RK[d] === RK[c])) continue;
      cand.push(c); candIdx.push(i);
      SEQ[n0] = RK[c] + 1;
      gains.push(pegPts(SEQ, n0 + 1, count0 + VL[c]));
    }
    const sum = cand.map(() => 0);

    const six = new Array(6), need = 6 - nShown, hid = [0, 0, 0, 0];
    const worlds = OPT.worlds;
    let made = 0, tries = 0, wsum = 0;
    const maxTries = worlds * 40;
    while (made < worlds) {
      let nh = 0, d0, d1, ok = false;
      if (OPT.infer && tries < maxTries) {
        tries++;
        // six cards for the opponent: the ones they have shown plus a random fill
        for (let i = 0; i < need; i++) {
          const j = i + Math.floor(rng() * (np - i));
          const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
          six[i] = pool[i];
        }
        for (let i = 0; i < nShown; i++) six[need + i] = shown[i];
        six.sort(byRank);
        const p = modelThrow(six, !ctx.dealer, OPT.tau, rng);
        d0 = six[TH_I[p]]; d1 = six[TH_J[p]];
        ok = true;
        for (let i = 0; i < nShown; i++) if (shown[i] === d0 || shown[i] === d1) { ok = false; break; }
        if (ok) {
          const kp = KEEP[p];
          for (let m = 0; m < 4 && ok; m++) {
            const c = six[kp[m]];
            let isShown = false;
            for (let i = 0; i < nShown; i++) if (shown[i] === c) { isShown = true; break; }
            if (isShown) continue;
            if (VL[c] < minV) ok = false; else hid[nh++] = c;
          }
        }
        if (!ok) continue;
      } else {
        // plain fill: any hidden cards that fit the "go"s, any two for their throw
        let got = 0, tr = 0;
        const lim = tries >= maxTries ? minV : 1;
        while (got < k + 2 && tr++ < 400) {
          const j = got + Math.floor(rng() * (np - got));
          const t = pool[got]; pool[got] = pool[j]; pool[j] = t;
          if (got < k && VL[pool[got]] < lim && tr < 300) continue;
          got++;
        }
        for (let i = 0; i < k; i++) hid[i] = pool[i];
        nh = k; d0 = pool[k]; d1 = pool[k + 1];
      }

      // the hands and crib of this imagined deal
      if (L_board) {
        const o4 = [];
        for (let i = 0; i < nShown; i++) o4.push(shown[i]);
        for (let i = 0; i < nh; i++) o4.push(hid[i]);
        L_ho = score5(o4[0], o4[1], o4[2], o4[3], st, false);
        L_cr = score5(ctx.thrown[0], ctx.thrown[1], d0, d1, st, true);
      }
      // How likely is it that an opponent holding THIS hand played the cards it did?
      // (a player who passes up points it could have taken probably couldn't take them)
      let wgt = 1;
      if (beta > 0 && moves.length) {
        for (const mv of moves) {
          const run = mv.run, n = run.length;
          for (let i = 0; i < n; i++) PR[i] = run[i];
          const chosen = shown[mv.j];
          let num = 0, den = 0;
          const consider = (c) => {
            if (mv.count + VL[c] > 31) return;
            PR[n] = RK[c] + 1;
            const e = Math.exp(beta * pegPts(PR, n + 1, mv.count + VL[c]));
            den += e; if (c === chosen) num = e;
          };
          for (let i = mv.j; i < nShown; i++) consider(shown[i]);
          for (let i = 0; i < nh; i++) consider(hid[i]);
          if (den > 0) wgt *= num / den;
        }
      }
      if (OPT.onWorld) OPT.onWorld(hid.slice(0, nh), wgt);   // tools only: what was imagined
      for (let i = 0; i < nh; i++) OR[i] = RK[hid[i]] + 1;
      const omAll = (1 << nh) - 1;
      for (let q = 0; q < cand.length; q++) {
        const c = cand[q];
        SEQ[n0] = RK[c] + 1;
        sum[q] += wgt * (gains[q] >= X ? 1
          : after(0, mmAll ^ (1 << candIdx[q]), omAll, n0 + 1, count0 + VL[c], gains[q], 0, -1, 2));
      }
      wsum += wgt;
      made++;
    }

    let top = -1;
    for (let q = 0; q < cand.length; q++) { sum[q] /= wsum; if (sum[q] > top) top = sum[q]; }
    const tie = L_board ? OPT.tie : OPT.tie * 1;
    const near = [];
    for (let q = 0; q < cand.length; q++) if (sum[q] >= top - tie) near.push(q);
    const q = near[Math.floor(rng() * near.length)];
    return { card: cand[q], why: gains[q] ? `takes ${gains[q]}` : "safe", win: top };
  }

  return {
    OPT, setData, analyse, play, goBound, modelThrow, score5, keyOf, init,
    get ready() { return !!D; },
    get hasBoard() { return !!(D && D.W); },
    _tables: () => ({ IDX4, T5, E4, RK, SU, VL, TH_I, TH_J, KEEP }),
  };
});
