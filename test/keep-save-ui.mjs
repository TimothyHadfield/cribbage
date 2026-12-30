// A game in progress is never thrown away without a question.
//   node test/keep-save-ui.mjs [--dir <folder to serve>] [--shots <folder>]
// Serves the folder itself and blocks every other address, so no room and no Firestore write can happen.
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
const server = http.createServer((q, r) => {
  const f = join(DIR, decodeURIComponent(new URL(q.url, "http://x").pathname).replace(/\/$/, "/index.html"));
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
  try {
    const ctx = await b.newContext({ ...ctxOpt, serviceWorkers: "block" });
    await ctx.route((u) => u.hostname !== "127.0.0.1", (r) => r.abort());
    const p = await ctx.newPage(); p.setDefaultTimeout(8000);
    const errs = []; p.on("pageerror", (e) => errs.push(e.message));
    const shot = (n) => (SHOTS ? p.screenshot({ path: join(SHOTS, `${tag}-${n}.png`) }) : null);
    const st = () => p.evaluate(() => {
      const s = JSON.parse(localStorage.getItem("cribbage.save.v1") || "null");
      const d = document.querySelector(".dialog-msg");
      return { key: s && s.game.key, menu: document.querySelector("#screen-menu").classList.contains("active"), ask: d ? d.textContent : null, resume: !document.querySelector("#btn-resume").hidden };
    });
    const load = async () => { await p.goto(URL_); await p.waitForFunction(() => window.App); await p.waitForTimeout(200); };
    const answer = async (yes) => { const s = p.locator(".dialog-actions button").nth(yes ? 1 : 0); if (await s.count()) await s.click(); await p.waitForTimeout(200); };
    const fresh = async () => { await load(); await p.evaluate(() => localStorage.clear()); await load(); await p.click("#btn-vs-cpu"); await p.waitForTimeout(300); return (await st()).key; };

    // "<" in the middle of a game
    let k = await fresh(), s;
    ok(k, `${tag}: a dealt game is saved`);
    await p.click("#btn-quit"); await p.waitForTimeout(200); s = await st();
    ok(s.ask && !s.menu && s.key === k, `${tag}: "<" asks and the game is still there`); await shot("1-leave");
    await answer(false); s = await st();
    ok(!s.menu && !s.ask && s.key === k, `${tag}: Cancel goes on with the same game`);
    if (!s.menu) { await p.click("#btn-quit"); await p.waitForTimeout(200); await answer(true); } s = await st();
    ok(s.menu && !s.key && !s.resume, `${tag}: Leave ends it`);
    await p.click("#btn-vs-cpu"); await p.waitForTimeout(250); s = await st();
    ok(!s.ask && !s.menu && s.key, `${tag}: Deal with nothing saved starts at once`);

    // Deal and Daily game over a saved one
    for (const id of ["#btn-vs-cpu", "#btn-daily"]) {
      k = await fresh(); await load(); s = await st();
      ok(s.menu && s.resume && s.key === k, `${tag}: after a reload the menu offers the saved game`);
      const at = await p.locator(id).boundingBox();
      // a quick double tap must not answer the question by accident
      await p.mouse.click(at.x + at.width / 2, at.y + at.height / 2); await p.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
      await p.waitForTimeout(250); s = await st();
      ok(s.key === k && s.menu, `${tag}: a double tap on ${id} keeps the saved game`);
      if (!s.ask && s.menu) { await p.click(id); await p.waitForTimeout(200); s = await st(); }
      ok(s.ask && s.key === k, `${tag}: ${id} asks before replacing it`); await shot("2-over" + id.replace("#", "-"));
      await answer(false); s = await st();
      ok(s.menu && s.key === k && s.resume, `${tag}: Cancel keeps the saved game`);
      if (s.menu) { await p.click(id); await p.waitForTimeout(200); await answer(true); s = await st(); }
      ok(!s.menu && s.key && s.key !== k, `${tag}: Start new starts the new one`);
    }

    // a friend's game must not eat the saved one (the online table is drawn from a made-up state: no room is opened)
    k = await fresh(); await load();
    const online = (winner) => p.evaluate((winner) => {
      const s = JSON.parse(localStorage.getItem("cribbage.save.v1") || "null"), base = window.__base || (window.__base = s.local.state);
      const state = Object.assign({}, base, winner == null ? {} : { winner, phase: "gameover" }), uid = state.uids[0];
      document.dispatchEvent(new CustomEvent("game:state", { detail: { mode: "online", seat: 0, pub: Engine.publicView(state), priv: Engine.privateView(state, uid), thinking: false, level: "medium", canUndo: false,
        net: { code: "TESTS", mySeat: 0, status: "playing", seats: [{ name: "A", kind: "human" }, { name: "B", kind: "human" }] } } }));
    }, winner);
    await online(null); await p.waitForTimeout(200); s = await st();
    ok(!s.menu && s.key === k, `${tag}: an online game leaves the saved one alone`);
    await p.click("#btn-quit"); await p.waitForTimeout(200); await answer(true); s = await st();
    ok(s.menu && s.key === k && s.resume, `${tag}: back from online, Resume is still there`);
    if (s.resume) { await p.click("#btn-resume"); await p.waitForTimeout(300); s = await st(); }
    ok(!s.menu && s.key === k, `${tag}: and it resumes`);
    ok(!errs.length, `${tag}: no page errors ${errs.slice(0, 2).join(" | ")}`);
  } catch (e) { ok(false, `${tag}: ${e.message.split("\n")[0]}`); }
  await b.close();
}
await run("393", "webkit", { viewport: { width: 393, height: 659 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
await run("1440", "chromium", { viewport: { width: 1440, height: 900 } });
server.close();
console.log(bad ? `\n${bad} FAILED` : "\nall ok");
process.exit(bad ? 1 : 0);
