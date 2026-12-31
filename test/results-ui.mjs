// A game counts exactly once, with the right details, also when the page is reloaded.
//   node test/results-ui.mjs [--dir <folder to serve>] [--shots <folder>]
// Serves the folder itself, blocks every other address and replaces js/net.js by an empty stand-in, so no
// room and no Firestore write can happen: the online table is drawn from made-up states.
import http from "node:http";
import { readFileSync, existsSync, statSync, mkdirSync } from "node:fs";
import { join, resolve, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { homedir } from "node:os";

const arg = (n, d) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d; };
const DIR = resolve(arg("dir", join(dirname(fileURLToPath(import.meta.url)), "..")));
const SHOTS = arg("shots", "");
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const NET = "window.Net = { active: false, snap: null, resume: async () => false, leave: async () => {}, submit: () => ({ ok: true }), stop() {} };";
const server = http.createServer((q, r) => {
  const path = decodeURIComponent(new URL(q.url, "http://x").pathname);
  if (path === "/js/net.js") { r.writeHead(200, { "Content-Type": "text/javascript" }); return r.end(NET); }
  const f = join(DIR, path.replace(/\/$/, "/index.html"));
  if (!existsSync(f) || statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { "Content-Type": TYPES[extname(f)] || "application/octet-stream" }); r.end(readFileSync(f));
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const URL_ = `http://127.0.0.1:${server.address().port}/`;
const pw = createRequire(join(homedir(), ".claude", "tools", "package.json"))("playwright");

let bad = 0;
const ok = (c, t) => { console.log((c ? "ok   " : "FAIL ") + t); if (!c) bad++; };

async function run(tag, engine, ctxOpt) {
  const b = await pw[engine].launch();
  const ctx = await b.newContext({ ...ctxOpt, serviceWorkers: "block" });
  await ctx.route((u) => u.hostname !== "127.0.0.1", (r) => r.abort());
  const p = await ctx.newPage(); p.setDefaultTimeout(8000);
  const errs = []; p.on("pageerror", (e) => errs.push(e.message));
  const shot = (n) => (SHOTS ? p.screenshot({ path: join(SHOTS, `${tag}-${n}.png`) }) : null);
  const load = async () => { await p.goto(URL_); await p.waitForFunction(() => window.App); await p.waitForTimeout(200); };
  const fresh = async (inRoom) => { await load(); await p.evaluate((r) => { localStorage.clear(); if (r) localStorage.setItem("online.cribbage", '"stand-in"'); }, inRoom); await load(); };
  // one step of an online game in this room, as js/net.js would hand it over
  const online = async (code, status, over) => {
    await p.evaluate(({ code, status, over }) => {
      const st = Object.assign(Engine.initGame([{ uid: "s0", name: "A" }, { uid: "s1", name: "B" }], () => 0.4), over);
      document.dispatchEvent(new CustomEvent("game:state", { detail: { mode: "online", seat: 0, pub: Engine.publicView(st), priv: Engine.privateView(st, "s0"), thinking: false, level: "medium", canUndo: false,
        net: { code, mySeat: 0, status, seats: [{ name: "A", kind: "human" }, { name: "B", kind: "human" }] } } }));
    }, { code, status, over: over || {} });
    await p.waitForTimeout(150);
  };
  const WON = { winner: 0, phase: "gameover", scores: [121, 95], handNumber: 9 };
  const totals = () => p.evaluate(() => ({ log: Profile.log(), games: JSON.parse(localStorage.getItem("profile:cribbage") || "{}").games || 0 }));
  const step = async (name, fn) => { try { await fn(); } catch (e) { ok(false, `${tag}: ${name}: ${e.message.split("\n")[0]}`); } };

  await step("online end screen", async () => {
    await fresh(true);
    await online("AAAAA", "playing"); await online("AAAAA", "finished", WON);
    let t = await totals();
    ok(t.log.length === 1 && t.games === 1, `${tag}: a finished online game is recorded (${t.log.length} in the log, ${t.games} in the totals)`);
    for (let i = 0; i < 2; i++) { await load(); await online("AAAAA", "finished", WON); }
    t = await totals();
    ok(t.log.length === 1 && t.games === 1, `${tag}: reloading its end screen twice records nothing more (${t.log.length}, ${t.games})`);
    ok(/You win/.test(await p.textContent("#banner-slot")), `${tag}: and the end screen is there again`); await shot("1-end-after-reload");
    await p.click("#actions button:last-child"); await online("BBBBB", "playing"); await online("BBBBB", "finished", WON);
    t = await totals();
    ok(t.log.length === 2 && t.games === 2, `${tag}: the next room counts as its own game (${t.log.length}, ${t.games})`);
  });

  await step("ended while closed", async () => {
    await fresh(true);
    await online("CCCCC", "playing"); await load(); await online("CCCCC", "finished", WON);
    let t = await totals();
    ok(t.log.length === 1 && t.log[0].r === "w", `${tag}: a game that ended while the page was closed still counts (${t.log.length})`);
    await load(); await online("CCCCC", "finished", WON);
    t = await totals();
    ok(t.log.length === 1 && t.games === 1, `${tag}: once (${t.log.length}, ${t.games})`);
  });

  ok(!errs.length, `${tag}: no page errors ${errs.slice(0, 2).join(" | ")}`);
  await b.close();
}
await run("393", "webkit", { viewport: { width: 393, height: 659 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
await run("1440", "chromium", { viewport: { width: 1440, height: 900 } });
server.close();
console.log(bad ? `\n${bad} FAILED` : "\nall ok");
process.exit(bad ? 1 : 0);
