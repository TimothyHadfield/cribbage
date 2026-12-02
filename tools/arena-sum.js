/* arena-sum.js — pool several `tools/arena.js ... --json` runs (one JSON per line).
 *     node tools/arena-sum.js results.jsonl [filterA]
 * Runs with different seeds are independent, so means are pair-weighted and the
 * 95% half-widths combine from each run's spread.
 */
"use strict";
const fs = require("fs");
const lines = fs.readFileSync(process.argv[2], "utf8").replace(/﻿/g, "").split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
const want = process.argv[3];
const groups = new Map();
for (const l of lines) {
  const r = JSON.parse(l);
  if (want && r.a !== want) continue;
  const k = r.a + "  vs  " + r.b + (r.target !== 121 ? " to " + r.target : "");
  if (!groups.has(k)) groups.set(k, []);
  groups.get(k).push(r);
}
for (const [k, rs] of groups) {
  let n = 0, w = 0, m = 0, vw = 0, vm = 0, ms = 0, seeds = [];
  for (const r of rs) {
    n += r.pairs; w += r.winRateA * r.pairs; m += r.marginA * r.pairs;
    // variance of one pair's score = (half/1.96)^2 * pairs
    vw += Math.pow(r.winHalf95 / 1.96, 2) * r.pairs * r.pairs;
    vm += Math.pow(r.marginHalf95 / 1.96, 2) * r.pairs * r.pairs;
    ms += r.msPerDecision.A.avg * r.pairs; seeds.push(r.seed);
  }
  const hw = 1.96 * Math.sqrt(vw) / n, hm = 1.96 * Math.sqrt(vm) / n;
  const W = w / n, M = m / n;
  console.log(`${k}: ${2 * n} games (seeds ${seeds.join(",")})`);
  console.log(`  win ${(W * 100).toFixed(1)}%  [${((W - hw) * 100).toFixed(1)}, ${((W + hw) * 100).toFixed(1)}]   margin ${M >= 0 ? "+" : ""}${M.toFixed(2)}  [${(M - hm).toFixed(2)}, ${(M + hm).toFixed(2)}]   A ${(ms / n).toFixed(1)} ms/decision`);
}
