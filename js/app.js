/* ============================================================================
 * app.js — the controller. Owns the screens, turns taps into actions, and
 * redraws whenever the transport publishes a new state. Sounds and motion are
 * worked out from the DIFFERENCE between the last view and this one, so the
 * same code animates the computer's moves and yours.
 * ==========================================================================*/

(function (root) {
  "use strict";
  const S = root.Score, E = root.Engine, UI = root.UI, AI = root.AI, T = root.TABLE;
  const FX = root.FX, Profile = root.Profile, CP = root.CribProfile;

  const $ = (id) => document.getElementById(id);
  const fx = (name, o) => { try { if (FX) FX.play(name, o); } catch (e) { /* never break the game for a sound */ } };
  const animOn = () => !!(T && T.animOn && T.animOn());
  const speed = () => { try { return FX && FX.settings.animSpeed === "fast" ? 0.55 : 1; } catch (e) { return 1; } };

  // --------------------------------------------------------------- elements
  const screens = { menu: $("screen-menu"), game: $("screen-game") };
  const promptBox = $("prompt"), actionsBox = $("actions");
  const oppHand = $("opp-hand"), yourHand = $("your-hand"), seqBox = $("seq");
  const starterSlot = $("starter-slot"), cribSlot = $("crib-slot"), countBig = $("count-big");
  const oppLabel = $("opp-label"), oppMeta = $("opp-meta"), youMeta = $("you-meta");
  const bannerSlot = $("banner-slot"), countView = $("count-view"), mid = $("mid");
  const scoresBox = $("scores"), undoBtn = $("btn-undo");
  const gameTitle = $("game-title"), gameSub = $("game-sub");

  // ------------------------------------------------------------------ state
  let current = null;        // { pub, priv, seat, mode, thinking, level, canUndo }
  let prev = null;           // the view before this one, for sounds and motion
  let selected = [];         // cards picked for the discard
  let hint = null;           // the discard advice, once asked for
  let level = "hard";
  let lastOpts = null;       // so "Play again" deals the same kind of game
  let game = null;           // { id, daily, day, hinted, recorded, muggins, bestHand, reviews }
  let claimVal = 0;
  let fan = null;
  let countToken = 0;
  let gameSeq = 0;
  let finaleUntil = 0, finaleTimer = 0; // the few seconds between the winning peg and the end banner

  const LEVEL_KEY = "cribbage.level.v1";
  const MUGGINS_KEY = "cribbage.muggins.v1";
  const SAVE_KEY = "cribbage.save.v1";
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
  const lsDel = (k) => { try { localStorage.removeItem(k); } catch (e) {} };
  let muggins = lsGet(MUGGINS_KEY) === "1";
  // Rule variants (off by default) and the computer's pace. All remembered.
  const SHORT_KEY = "cribbage.short.v1", FIVE_KEY = "cribbage.five.v1", CPU_SPEED_KEY = "cribbage.cpuspeed.v1";
  let shortGame = lsGet(SHORT_KEY) === "1";
  let fiveCard = lsGet(FIVE_KEY) === "1";
  let cpuFast = lsGet(CPU_SPEED_KEY) === "fast";
  /** Engine options for a new game vs the computer. Five-card is always to 61. */
  const variantOpts = () => (fiveCard ? { fiveCard: true, target: 61 } : shortGame ? { target: 61 } : {});
  const BASE_PACE = Object.assign({}, root.Local.pace);
  function applyPace() {
    const k = cpuFast ? 0.4 : 1;
    root.Local.pace = { discard: Math.round(BASE_PACE.discard * k), cut: Math.round(BASE_PACE.cut * k), play: Math.round(BASE_PACE.play * k) };
  }
  applyPace();
  const online = () => !!current && current.mode === "online";
  /** Moves go to whichever transport drew the table: local.js (vs computer) or net.js (a friend online). */
  const tx = () => (online() ? root.Net : root.Local);

  function showScreen(name) {
    for (const k of Object.keys(screens)) screens[k].classList.toggle("active", k === name);
  }

  // ============================================================ kits setup ==
  if (FX) FX.init({ game: "cribbage", accent: "#6ea8fe" });
  if (FX) FX.define("peg", (k) => { k.tone({ f: 640, f2: 470, dur: 0.07, vol: 0.5, type: "triangle" }); k.noise({ f: 2600, filter: "bandpass", dur: 0.03, vol: 0.35 }); });

  if (Profile) {
    Profile.init({
      game: "cribbage", levels: CP.LEVELS, achievements: CP.ACHIEVEMENTS,
      modes: { help: { name: "Computer, with help" }, friends: { hide: true }, online: { name: "Online" } },
      log: CP.LOG,
      daily: { title: "Daily game", onPlay: () => startDaily() },
      onChange: () => paintMe(),
    });
  }
  function paintMe() {
    if (!Profile) return;
    $("btn-stats").innerHTML = Profile.avatarSVG(Profile.avatar, 26);
    $("btn-stats-menu").innerHTML = Profile.avatarSVG(Profile.avatar, 22) + "<span>My stats</span>";
    const done = Profile.daily.played();
    $("btn-daily").innerHTML = done ? 'Daily game <span class="daily-done">✓ played</span>' : "Daily game";
    $("btn-resume").hidden = !readSave();
    const v = variantOpts();
    $("menu-sub").textContent = v.fiveCard ? "Five-card cribbage to 61 against the computer."
      : v.target === 61 ? "Play to 61 against the computer." : "Play to 121 against the computer.";
  }
  // a challenge game whose save is gone was given up; one that can be resumed stays open
  if (Profile) Profile.settle(!!readSave());
  paintMe();
  $("btn-stats").addEventListener("click", () => Profile && Profile.openPanel());
  $("btn-stats-menu").addEventListener("click", () => Profile && Profile.openPanel());

  // the boards: a decorative one on the menu, the live one in the game
  const menuBoard = root.PegBoard.create($("menu-board"));
  menuBoard.set([74, 96], [68, 87]);
  const board = root.PegBoard.create($("pegboard"));

  // ================================================================= menu ==
  function pressLevel() {
    for (const b of $("difficulty").querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.level === level));
  }
  for (const b of $("difficulty").querySelectorAll("button")) {
    b.addEventListener("click", () => { level = b.dataset.level; lsSet(LEVEL_KEY, level); pressLevel(); });
  }

  function enterGame(opts) {
    const mark = document.querySelector("[data-pf-mark]"); if (mark) { mark.dataset.pfMark = "g"; if (Profile) Profile.refreshChallenge(); }
    selected = []; hint = null; prev = null; current = null; claimVal = 0;
    gameTitle.textContent = opts.daily ? "Daily game" : "You vs the computer";
    gameSub.textContent = (opts.level[0].toUpperCase() + opts.level.slice(1)) + " computer" +
      (opts.fiveCard ? " · five-card" : opts.target === 61 ? " · to 61" : "") + (opts.muggins ? " · muggins" : "");
    gameSub.title = AI.describeLevel(opts.level);
    showScreen("game");
  }

  /** Tells the game log this game is on (also after a reload: the same key carries on). */
  function logBegin() {
    if (!Profile || !lastOpts) return;
    Profile.begin({ key: game.key || "c0", mode: "computer", level: lastOpts.level, players: 2, variant: CP.variantName(lastOpts), daily: game.daily, seed: lastOpts.seed });
  }
  const challenge = () => !!Profile && Profile.isChallenge(online() ? "online" : "g");
  const chalOpen = () => { const o = Profile && Profile.openGame(); return !!(o && o.c); };
  /** A saved challenge game would be lost: ask first. */
  const giveUpChal = () => (Profile ? Profile.confirmQuit("g", { title: "Give up your challenge game?", ok: "Give up" }) : Promise.resolve(true));
  /** A new game takes the place of the saved one: ask first, whatever kind it is. */
  async function giveUpSaved() {
    if (chalOpen()) return giveUpChal();
    const s = readSave();
    if (!s) return true;
    if (!s.game.daily) return appConfirm("Start a new game? Your saved game will be lost.", "Start new");
    if (!(await appConfirm("Start a new game? The Daily game counts as a loss.", "Start new"))) return false;
    dailyLoss(s.game);
    return true;
  }
  /** Leaving an unfinished Daily game is a loss, by "<" or by starting another game. */
  function dailyLoss(g) {
    if (!Profile || g.recorded) return;
    g.recorded = true;
    Profile.recordResult({ mode: "computer", level: "hard", won: false, daily: true, date: g.day, log: { abort: true } });
  }
  function newGame(opts) {
    lastOpts = opts;
    gameSeq++;
    game = { id: gameSeq, key: "c" + Date.now().toString(36), daily: !!opts.daily, day: opts.day || null, hinted: false, recorded: false,
             muggins: !!opts.muggins, bestHand: 0, reviews: [], seen: {}, pegged: 0, firstDealer: null };
    logBegin();
    enterGame(opts);
    root.Local.start(opts);
  }

  // ---- the game in progress survives a reload (or iOS dropping the tab) ----
  function readSave() {
    try { const s = JSON.parse(lsGet(SAVE_KEY) || "null"); return s && s.local && s.local.state && s.local.state.winner === null ? s : null; }
    catch (e) { return null; }
  }
  function saveGame() {
    if (!current || current.mode !== "local" || !game) return;
    if (current.pub.winner !== null) { lsDel(SAVE_KEY); return; }
    const snap = root.Local.snapshot();
    if (snap) lsSet(SAVE_KEY, JSON.stringify({ local: snap, game, lastOpts }));
  }
  function resumeGame() {
    const s = readSave();
    if (!s) { lsDel(SAVE_KEY); paintMe(); return; }
    lastOpts = s.lastOpts;
    gameSeq++;
    game = Object.assign({ pegged: 0, firstDealer: null }, s.game, { id: gameSeq });
    logBegin();
    enterGame(lastOpts);
    if (!root.Local.resume(s.local).ok) { lsDel(SAVE_KEY); leaveGame(); }
  }
  $("btn-resume").addEventListener("click", resumeGame);

  $("btn-vs-cpu").addEventListener("click", async () => (await giveUpSaved()) && newGame(Object.assign({ level, muggins, yourName: "You", cpuName: "Computer" }, variantOpts())));

  async function startDaily() {
    if (!Profile) return;
    if (Profile.daily.played()) { Profile.openPanel({ tab: "daily" }); return; }
    if (Profile.isOpen && Profile.isOpen()) Profile.closePanel();   // first, or the question sits behind it
    const day = Profile.daily.date(), s = readSave();
    if (s && s.game.daily && s.game.day === day) { resumeGame(); return; }   // today's is already on: never the same cards again
    if (!(await giveUpSaved())) return;
    newGame({ level: "hard", muggins, yourName: "You", cpuName: "Computer", daily: true, day, seed: Profile.daily.seed(day, "deal") });
  }
  $("btn-daily").addEventListener("click", startDaily);

  // ============================================== online with a friend ==
  // A room with a short code (js/net.js + the shared kit). The sheet is the
  // lobby; once the host starts, the game screen draws from net.js exactly as
  // it does from local.js.
  const NAME_KEY = "cribbage.netname.v1";
  let netBusy = false, netMsg = "", joining = false, netTry = 0;
  function netToast(text) {
    let t = $("net-toast");
    if (!t) { t = UI.el("div", "net-toast"); t.id = "net-toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
    t.textContent = text; t.hidden = false;
    clearTimeout(netToast.timer);
    netToast.timer = setTimeout(() => { t.hidden = true; }, 3500);
  }
  function buildOnline(sheet) {
    const body = UI.el("div", "sheet-body net");
    const s = root.Net.snap;
    if (s && s.status === "joining") {
      body.appendChild(UI.el("p", "set-why", s.askingHost ? "Waiting for the host to let you in…" : `Joining ${s.code || ""}…`));
      const row = UI.el("div", "net-row");
      row.appendChild(UI.button("Cancel", "ghost", () => { callOff(); closeSheet(); }));
      body.appendChild(row);
    } else if (s && s.status === "lobby") {
      body.appendChild(UI.el("h4", null, "Room code"));
      body.appendChild(UI.el("div", "net-code", s.code));
      body.appendChild(UI.el("p", "set-why", "Your friend opens this page, taps Play a friend online, and types the code."));
      s.seats.forEach((q, i) => {
        const row = UI.el("div", "set-row");
        const who = q.kind === "computer" ? "Computer" : q.kind === "empty" ? "Open seat" : q.name + (i === s.mySeat ? " (you)" : "");
        const lab = UI.el("span", "lab" + (q.kind === "empty" ? " muted" : ""), who);
        row.appendChild(lab);
        if (q.isHost) row.appendChild(UI.el("span", "set-why", "host"));
        body.appendChild(row);
      });
      const row = UI.el("div", "net-row");
      if (s.isHost) row.appendChild(UI.button("Start", "primary", async () => { const r = await root.Net.start(); if (!r.ok) netToast(r.message); }));
      else row.appendChild(UI.el("span", "set-why grow", "Waiting for the host to start."));
      row.appendChild(UI.button("Leave", "ghost", () => { root.Net.leave(); closeSheet(); }));
      body.appendChild(row);
      if (s.isHost && s.seats.some((q) => q.kind === "empty")) body.appendChild(UI.el("p", "set-why", "Start before anyone joins and you play the computer."));
    } else {
      const name = document.createElement("input");
      name.className = "net-inp"; name.id = "net-name"; name.maxLength = 20; name.placeholder = "Your name";
      name.autocomplete = "nickname"; name.value = lsGet(NAME_KEY) || "";
      body.appendChild(name);
      const mk = UI.button("Make a room", "primary", () => netGo("create"), netBusy);
      mk.id = "net-create"; mk.classList.add("wide");
      body.appendChild(mk);
      const row = UI.el("div", "net-row");
      const code = document.createElement("input");
      code.className = "net-inp"; code.id = "net-code"; code.maxLength = 5; code.placeholder = "Room code";
      code.autocapitalize = "characters"; code.autocomplete = "off"; code.spellcheck = false;
      row.appendChild(code);
      const jb = UI.button("Join", "", () => netGo("join"), netBusy);
      jb.id = "net-join";
      row.appendChild(jb);
      body.appendChild(row);
      if (netMsg) body.appendChild(UI.el("p", "set-why bad", netMsg));
    }
    sheet.appendChild(body);
  }
  async function netGo(kind) {
    if (netBusy) return;
    const nm = ($("net-name").value || "").trim().slice(0, 20) || "Player";
    lsSet(NAME_KEY, nm);
    const code = ($("net-code").value || "").trim().toUpperCase();
    const mine = ++netTry;
    netBusy = true; joining = kind === "join"; netMsg = ""; openSheet("Play a friend online", buildOnline);
    const r = kind === "create" ? await root.Net.create(nm) : await root.Net.join(code, nm);
    if (mine !== netTry) return;   // called off meanwhile: callOff() has freed the form
    netBusy = joining = false;
    if (!r.ok && !r.left) netMsg = r.message || "That didn't work. Try again.";
    if ($("sheet-back") && !online()) openSheet("Play a friend online", buildOnline);
  }
  /** Leaves a join that has no answer yet. */
  function callOff() { netTry++; netBusy = joining = false; root.Net.leave(); }
  $("btn-online").addEventListener("click", async () => {
    if (!(await giveUpChal())) return;   // a regular saved game just waits on the menu
    if (chalOpen()) { Profile.abandon(); lsDel(SAVE_KEY); paintMe(); }
    netMsg = ""; openSheet("Play a friend online", buildOnline); });
  document.addEventListener("net:room", (e) => {
    const s = e.detail;
    if (["closed", "left", "none"].includes(s.status)) {
      if (Profile && s.status === "closed") Profile.cancel("online");   // the host closed it: not your loss
      if (online()) { netToast(s.status === "closed" ? "The room was closed." : "You left the room."); leaveGame(); }
      return;
    }
    // keep the lobby sheet current while it's open
    const open = $("sheet-back") && $("sheet-back").querySelector(".sheet-body.net");
    if (open && (s.status === "lobby" || s.status === "joining")) openSheet("Play a friend online", buildOnline);
  });
  document.addEventListener("net:error", (e) => netToast(e.detail));
  function enterOnline(s) {
    closeSheet();
    // a saved game against the computer keeps its save and its record: Resume is there again after this one
    if (!readSave()) { lsDel(SAVE_KEY); if (Profile) Profile.abandon(); }
    root.Local.stop();
    gameSeq++;
    lastOpts = null;
    game = { id: gameSeq, daily: false, day: null, hinted: false, recorded: false, muggins: false, bestHand: 0, reviews: [], seen: {}, pegged: 0, firstDealer: null };
    selected = []; hint = null; prev = null; current = null; claimVal = 0;
    const opp = s.seats[1 - s.mySeat] || {};
    // Back on the end screen of a finished room (a reload): it is already recorded, unless it ended while this
    // page was closed. Then the game this browser began in the room is still open.
    const open = Profile && Profile.openGame("online");
    const back = !!(open && open.key === s.code);
    if (s.status === "finished" && !back) game.recorded = true;
    game.partial = back;   // the hands before the reload were not seen by this page: no averages from the rest
    if (Profile && s.status === "playing") Profile.begin({ slot: "online", key: s.code, mode: "online", players: 2, variant: "To 121" });
    const mark = document.querySelector("[data-pf-mark]"); if (mark) { mark.dataset.pfMark = "online"; if (Profile) Profile.refreshChallenge(); }
    gameTitle.textContent = "Online · room " + s.code;
    gameSub.textContent = "You vs " + (opp.kind === "computer" ? "the computer" : opp.name || "your friend");
    gameSub.title = "";
    showScreen("game");
  }

  // ================================================================ sheets ==
  let sheetDone = null;   // the phone's Back closes an open sheet (profile kit)
  function openSheet(title, build, tabs) {
    const kept = sheetDone; sheetDone = null;   // a sheet drawn again keeps its one Back step
    closeSheet();
    const back = UI.el("div", "sheet-back");
    back.id = "sheet-back";
    const sheet = UI.el("div", "sheet");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-label", title);
    const head = UI.el("div", "sheet-head");
    head.appendChild(UI.el("h3", null, title));
    const x = UI.el("button", "icon-btn", "✕");
    x.setAttribute("aria-label", "Close");
    x.addEventListener("click", shutSheet);
    head.appendChild(x);
    sheet.appendChild(head);
    build(sheet);
    back.appendChild(sheet);
    back.addEventListener("click", (e) => { if (e.target === back) shutSheet(); });
    document.body.appendChild(back);
    x.focus();
    sheetDone = kept || (Profile ? Profile.backStep(shutSheet) : null);
  }
  /** The player closes it (X, outside, Escape, the phone's Back): that also calls off a join in progress. */
  function shutSheet() {
    const s = root.Net && root.Net.snap;
    if (joining && $("sheet-back") && $("sheet-back").querySelector(".sheet-body.net") && !(s && s.status === "lobby")) callOff();
    closeSheet();
  }
  function closeSheet() {
    const b = $("sheet-back"); if (b) b.remove();
    const done = sheetDone; sheetDone = null; if (done) done();
  }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("sheet-back")) shutSheet(); });

  /** One on/off rule: a switch, with its one-line explanation behind a "?". */
  function ruleSwitch(body, id, label, explain, on, set) {
    const row = UI.el("div", "set-row");
    const lab = UI.el("span", "lab");
    const l = UI.el("label", null, label);
    l.htmlFor = id;
    lab.appendChild(l);
    const q = UI.el("button", "q", "?");
    q.type = "button";
    q.setAttribute("aria-label", "What is " + label.toLowerCase() + "?");
    lab.appendChild(q);
    row.appendChild(lab);
    const sw = UI.el("label", "switch");
    const inp = document.createElement("input");
    inp.type = "checkbox"; inp.id = id; inp.checked = on;
    sw.appendChild(inp); sw.appendChild(UI.el("span"));
    row.appendChild(sw);
    body.appendChild(row);
    const why = UI.el("div", "set-why", explain);
    why.hidden = true;
    body.appendChild(why);
    q.addEventListener("click", () => { why.hidden = !why.hidden; });
    inp.addEventListener("change", () => { set(inp.checked); paintMe(); });
    return row;
  }

  function buildSettings(sheet) {
    const body = UI.el("div", "sheet-body");
    body.appendChild(UI.el("h4", null, "Rules"));
    ruleSwitch(body, "set-muggins", "Muggins",
      "You count your own hand and crib. Miss points and the computer takes them. Starts with your next game.",
      muggins, (v) => { muggins = v; lsSet(MUGGINS_KEY, v ? "1" : "0"); });
    const shortRow = ruleSwitch(body, "set-short", "Short game (61)",
      "First to 61 wins instead of 121. Skunk under 31. Starts with your next game.",
      shortGame, (v) => { shortGame = v; lsSet(SHORT_KEY, v ? "1" : "0"); });
    const dimShort = () => shortRow.classList.toggle("dim", fiveCard);
    ruleSwitch(body, "set-five", "Five-card",
      "Five cards, keep three. Play stops at the first 31 or go. First non-dealer gets 3. To 61.",
      fiveCard, (v) => { fiveCard = v; lsSet(FIVE_KEY, v ? "1" : "0"); dimShort(); });
    dimShort();

    body.appendChild(UI.el("h4", null, "Computer"));
    const sp = UI.el("div", "set-row");
    const spl = UI.el("span", "lab", "Speed");
    sp.appendChild(spl);
    const seg = UI.el("div", "seg");
    seg.setAttribute("role", "group"); seg.setAttribute("aria-label", "Computer speed");
    for (const [val, txt] of [["normal", "Normal"], ["fast", "Fast"]]) {
      const b = UI.el("button", null, txt);
      b.type = "button"; b.dataset.cpuspeed = val;
      b.setAttribute("aria-pressed", String(cpuFast === (val === "fast")));
      b.addEventListener("click", () => {
        cpuFast = val === "fast"; lsSet(CPU_SPEED_KEY, val); applyPace();
        for (const x of seg.children) x.setAttribute("aria-pressed", String(x === b));
      });
      seg.appendChild(b);
    }
    sp.appendChild(seg);
    body.appendChild(sp);

    body.appendChild(UI.el("h4", null, "Sound & effects"));
    if (FX) FX.renderSettings(body);
    sheet.appendChild(body);
  }
  $("btn-settings").addEventListener("click", () => openSheet("Settings", buildSettings));
  $("btn-settings-menu").addEventListener("click", () => openSheet("Settings", buildSettings));
  $("btn-rules").addEventListener("click", () => openSheet("How cribbage works", (sheet) => {
    const body = UI.el("div", "sheet-body");
    body.appendChild($("rules-text").content.cloneNode(true));
    sheet.appendChild(body);
  }));

  /** Log + count review, as tabs. Used by the phone sheet and the laptop side column. */
  let infoTab = "counts";
  function buildInfo(box) {
    const tabs = UI.el("div", "sheet-tabs");
    tabs.setAttribute("role", "tablist");
    const body = UI.el("div", "sheet-body");
    const draw = () => {
      for (const b of tabs.children) b.setAttribute("aria-selected", String(b.dataset.tab === infoTab));
      if (!current) { body.textContent = ""; return; }
      if (infoTab === "counts") UI.renderReviews(body, game ? game.reviews : [], current.seat);
      else UI.renderLog(body, current.pub.log, current.seat);
    };
    for (const [id, label] of [["counts", "Counts"], ["log", "Log"]]) {
      const b = UI.el("button", null, label);
      b.dataset.tab = id; b.setAttribute("role", "tab");
      b.addEventListener("click", () => { infoTab = id; draw(); });
      tabs.appendChild(b);
    }
    box.appendChild(tabs);
    box.appendChild(body);
    draw();
    box._draw = draw;
  }
  $("btn-log").addEventListener("click", () => openSheet("This game", buildInfo));
  const side = $("side-col");
  buildInfo(side);
  const redrawInfo = () => {
    if (side._draw) side._draw();
    const s = document.querySelector("#sheet-back .sheet");
    if (s && s._draw) s._draw();
  };

  // ========================================================== leaving =====
  function appConfirm(message, okText) {
    return new Promise((resolve) => {
      const back = UI.el("div", "dialog-back");
      const box = UI.el("div", "dialog");
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-modal", "true");
      box.appendChild(UI.el("p", "dialog-msg", message));
      const row = UI.el("div", "dialog-actions");
      const done = (answer) => { document.removeEventListener("keydown", onKey, true); back.remove(); resolve(answer); };
      const onKey = (e) => {
        if (e.key === "Escape") { e.preventDefault(); done(false); }
        else if (e.key === "Enter") {
          if (box.contains(document.activeElement) && document.activeElement.tagName === "BUTTON") return;   // Enter presses the button it is on
          e.preventDefault(); done(true);
        }
      };
      row.appendChild(UI.button("Cancel", "ghost", () => done(false)));
      const ok = UI.button(okText || "OK", "primary", () => done(true));
      row.appendChild(ok);
      box.appendChild(row);
      back.appendChild(box);
      back.addEventListener("click", (e) => { if (e.target === back) done(false); });
      document.addEventListener("keydown", onKey, true);
      document.body.appendChild(back);
      ok.focus();
    });
  }

  $("btn-quit").addEventListener("click", async () => {
    const live = current && current.pub.winner === null;
    if (live && challenge()) { if (!(await Profile.confirmQuit(online() ? "online" : "g"))) return; leaveGame(); return; }
    if (live && online() && !(await appConfirm("Leave the room? A computer takes your seat.", "Leave"))) return;
    if (live && game && game.daily) {
      if (!(await appConfirm("Leave the Daily game? It counts as a loss.", "Leave"))) return;
      dailyLoss(game);
    } else if (live && !online() && !(await appConfirm("Leave this game? It will be lost.", "Leave"))) return;
    leaveGame();
  });

  function leaveGame() {
    const wasOnline = online();
    if (Profile) Profile.abandon(wasOnline ? "online" : "g");   // nothing open any more = nothing happens
    if (wasOnline || (root.Net && root.Net.active)) root.Net.leave();
    root.Local.stop();
    if (!wasOnline) lsDel(SAVE_KEY);   // leaving a friend's room never touches the saved game
    if (fan && fan.disconnect) fan.disconnect();
    fan = null; current = null; prev = null; selected = []; hint = null;
    countToken++;
    paintMe();
    showScreen("menu");
  }

  undoBtn.addEventListener("click", () => {
    if (!current || !current.canUndo || challenge()) return;
    if (root.Local.undo().ok) { if (Profile) Profile.used("undo"); selected = []; fx("whoosh", { vol: 0.6 }); }
  });

  // ============================================================== rendering
  document.addEventListener("game:state", (e) => {
    if (e.detail.mode === "online" && !online()) enterOnline(e.detail.net);
    prev = current;
    current = e.detail;
    // a new game's first view must not animate from the last game's
    if (prev && (prev.pub.handNumber > current.pub.handNumber)) prev = null;
    // points from the play (and his heels), for the log: here, not in render() (it redraws the same move);
    // signed, so an Undo takes them back
    const a = prev && prev.pub, b = current.pub;
    if (game && a && a.handNumber === b.handNumber && (a.phase === "pegging" || a.phase === "cut")) {
      const shown = a.showWho == null && b.showWho === current.seat ? b.showPoints || 0 : 0;   // the first count lands in the same step as the last card
      game.pegged = (game.pegged || 0) + Math.max(b.scores[current.seat] - a.scores[current.seat] - shown, shown ? 0 : -121);
    }
    render();
    saveGame();
  });

  function render() {
    if (!current) return;
    const { pub, priv, seat, thinking } = current;
    const opp = E.other(seat);
    const p = prev && prev.pub;
    const newHand = !p || p.handNumber !== pub.handNumber;
    const scored = !!p && (pub.scores[0] !== p.scores[0] || pub.scores[1] !== p.scores[1]);

    undoBtn.disabled = !current.canUndo || challenge();
    if (game && game.firstDealer == null && pub.handNumber === 1) game.firstDealer = pub.dealer;
    $("felt").dataset.phase = pub.phase;

    // ---- scores + the peg board ----
    renderScores(pub, seat, opp);
    board.setTarget(pub.target || 121);
    board.set([pub.scores[opp], pub.scores[seat]], [pub.prevScores[opp], pub.prevScores[seat]], { animate: !!p && animOn() })
      .then(() => { if (scored) fx("peg"); });

    // ---- opponent ----
    oppLabel.textContent = pub.names[opp];
    const oppRevealed = seat === 0 ? pub.revealed1 : pub.revealed0;
    const oppPlayed = seat === 0 ? pub.pegPlayed1 : pub.pegPlayed0;
    const oppSize = seat === 0 ? pub.handSize1 : pub.handSize0;
    oppHand.textContent = "";
    if (oppRevealed.length) {
      for (const c of oppRevealed) oppHand.appendChild(UI.cardEl(c, { mini: true }));
    } else {
      for (let i = 0; i < oppSize; i++) oppHand.appendChild(UI.cardEl(null));
      if (oppPlayed.length) {
        if (oppSize) oppHand.appendChild(UI.el("span", "sep"));
        for (const c of oppPlayed) { const n = UI.cardEl(c, { mini: true }); n.classList.add("played"); oppHand.appendChild(n); }
      }
    }
    oppMeta.textContent = pub.phase === "pegging" && pub.pegTurn === opp ? (thinking ? "thinking…" : "to play")
      : pub.phase === "discard" && (opp === 0 ? pub.discarded0 : pub.discarded1) ? "has thrown"
      : pub.phase === "discard" && thinking ? "thinking…"
      : pub.dealer === opp ? "deals" : "";
    oppMeta.className = "meta" + (pub.phase === "pegging" && pub.pegTurn === opp ? " turn" : "");

    // ---- crib, starter, the count ----
    cribSlot.textContent = "";
    cribSlot.classList.toggle("is-mine", pub.dealer === seat);
    const nCrib = pub.cribCount;
    if (!nCrib) cribSlot.appendChild(UI.el("div", "tbl-spot"));
    for (let i = 0; i < nCrib; i++) {
      const b = UI.cardEl(null);
      b.style.transform = `translate(${i * 1.5}px, ${-i * 1.5}px) rotate(${(i % 2 ? 2 : -2)}deg)`;
      cribSlot.appendChild(b);
    }
    if (p && nCrib > p.cribCount && !newHand) fx("cardSlide");

    starterSlot.textContent = "";
    if (pub.starter == null) {
      const d = UI.el("div");
      T.deck(d, 52 - 12 - 0, { pattern: "lattice", cls: "tbl-blue", badge: false, max: 6 });
      starterSlot.appendChild(d);
    } else {
      const s = UI.cardEl(pub.starter);
      starterSlot.appendChild(s);
      if (p && p.starter == null && !newHand) { fx("cardFlip"); if (FX && animOn()) FX.pop(s); }
    }

    countBig.textContent = pub.phase === "pegging" ? String(pub.pegCount) : "—";
    seqBox.textContent = "";
    seqBox.style.setProperty("--n", String(Math.max(2, pub.pegSeq.length)));   // the pile overlaps more as it grows
    const grew = p && !newHand && pub.pegSeq.length > p.pegSeq.length;
    pub.pegSeq.forEach((c, i) => {
      const n = UI.cardEl(c);
      if (grew && i === pub.pegSeq.length - 1 && animOn()) {
        const mine = (seat === 0 ? pub.pegPlayed0 : pub.pegPlayed1).includes(c);
        n.classList.add(mine ? "in-up" : "in-down");
      }
      seqBox.appendChild(n);
    });
    if (grew) fx("cardDeal", { vol: 0.8 });

    // ---- what the last card scored ("Computer: fifteen for 2", "You: go"), on the table ----
    const call = $("peg-call");
    if (pub.phase !== "pegging" || newHand) call.textContent = "";
    else if (p && (pub.logCount !== p.logCount || pub.pegSeq.length !== p.pegSeq.length)) {
      const added = Math.min(pub.log.length, Math.max(0, (pub.logCount || 0) - (p.logCount || 0)));
      const lines = pub.log.slice(pub.log.length - added).filter((e) => e.by != null && (e.points > 0 || / go$/.test(e.text)));
      call.textContent = lines.map((e) => e.text).join(" · ");
    }

    // ---- your cards ----
    renderHand(pub, priv, seat, newHand);

    // ---- show vs table ----
    const showing = pub.phase === "show";
    mid.hidden = showing;
    $("felt").querySelector(".opp-row").hidden = showing;
    countView.hidden = !showing;
    if (!showing) countToken++;

    youMeta.textContent = pub.phase === "pegging" && pub.pegTurn === seat ? "your turn" : "";
    youMeta.className = pub.phase === "pegging" && pub.pegTurn === seat ? "turn" : "";

    // points scored since the last view: float the number by the score
    if (p && !newHand) {
      for (const s of [seat, opp]) {
        const gain = pub.scores[s] - p.scores[s];
        if (gain > 0 && FX && animOn()) {
          const target = scoresBox.querySelector(`[data-seat="${s}"] .pts`);
          if (target) FX.floatText(target, "+" + gain, "var(--good)");
        }
        if (gain > 0 && pub.phase === "pegging") fx("chip", { vol: 0.7 });
      }
    }
    if (newHand && p) fx("shuffle");

    // The winning peg stays on the normal table a few seconds (winner's score glowing) before the
    // end banner: the ending is a moment, not a cut (Catan lesson, 2026-11-25).
    if (pub.phase === "gameover" && p && p.phase !== "gameover") {
      const ms = cpuFast ? 2300 : 4500;
      finaleUntil = Date.now() + ms;
      clearTimeout(finaleTimer);
      // prev = current: the redraw must not see the winning move as new again (no restart, no re-float)
      finaleTimer = setTimeout(() => { if (current && current.pub.phase === "gameover") { prev = current; render(); } }, ms + 20);
    } else if (pub.phase !== "gameover") finaleUntil = 0;
    renderPhase(pub, priv, seat, opp, thinking);
    trackReviews(pub, seat);
    redrawInfo();
    if (pub.phase === "gameover") finishGame(pub, seat);
  }

  function renderScores(pub, seat, opp) {
    scoresBox.textContent = "";
    const one = (s, color, right) => {
      const box = UI.el("div", "sc" + (pub.phase === "gameover" && pub.winner === s ? " champ" : ""));
      box.dataset.seat = String(s);
      if (right) box.style.flexDirection = "row-reverse";
      const dot = UI.el("span", "dot"); dot.style.background = color;
      box.appendChild(dot);
      box.appendChild(UI.el("span", "nm", pub.names[s]));
      box.appendChild(UI.el("span", "pts", String(pub.scores[s])));
      const gain = pub.scores[s] - pub.prevScores[s];
      box.appendChild(UI.el("span", "gain", gain > 0 ? "+" + gain : ""));
      return box;
    };
    scoresBox.appendChild(one(seat, "var(--you)", false));
    scoresBox.appendChild(one(opp, "var(--opp)", true));
  }

  function renderHand(pub, priv, seat, newHand) {
    const focusedIdx = (() => { const a = document.activeElement; return a && yourHand.contains(a) ? Array.from(yourHand.children).indexOf(a) : -1; })();
    const myPlayed = seat === 0 ? pub.pegPlayed0 : pub.pegPlayed1;
    const myTurn = pub.phase === "pegging" && pub.pegTurn === seat;
    const canPick = pub.phase === "discard" && priv.dealt.length === 0;
    let cards, played = [];
    if (pub.phase === "show" || pub.phase === "gameover") cards = priv.dealt.length ? priv.dealt : priv.hand;
    else if (pub.phase === "pegging") { cards = priv.hand; played = myPlayed; }
    else cards = priv.hand;

    const els = [];
    for (const c of cards) {
      const legal = myTurn && pub.pegCount + S.valueOf(c) <= 31;
      els.push(UI.cardEl(c, { playable: canPick || legal, selected: selected.includes(c), dim: myTurn && !legal }));
    }
    for (const c of played) els.push(UI.cardEl(c, { played: true }));
    if (fan && fan.disconnect) fan.disconnect();
    fan = T.fan(yourHand, els, { pick: false, lift: 16, spread: 0.66, maxRot: 9, minHeight: 60 });
    if (newHand && animOn() && (pub.phase === "discard")) {
      yourHand.classList.remove("deal-anim"); void yourHand.offsetWidth;
      els.forEach((n, i) => { n.style.animationDelay = Math.round(i * 70 * speed()) + "ms"; });
      yourHand.classList.add("deal-anim");
    } else yourHand.classList.remove("deal-anim");
    if (focusedIdx >= 0) {
      const next = yourHand.children[Math.min(focusedIdx, yourHand.children.length - 1)];
      const target = next && next.classList.contains("playable") ? next : yourHand.querySelector(".playable");
      if (target) target.focus({ preventScroll: true });
    }
  }

  /** The prompt and the buttons — everything that depends on whose move it is. */
  function renderPhase(pub, priv, seat, opp, thinking) {
    actionsBox.textContent = "";
    bannerSlot.textContent = "";

    if (pub.phase === "gameover" && Date.now() < finaleUntil) {
      const won = pub.winner === seat;
      UI.renderPrompt(promptBox, won ? "You win!" : pub.names[pub.winner] + " wins!", `${pub.scores[seat]}–${pub.scores[opp]}`);
      return;
    }
    if (pub.phase === "gameover") {
      const won = pub.winner === seat;
      const banner = UI.el("div", "banner");
      banner.appendChild(UI.el("h2", null, won ? "You win" : pub.names[pub.winner] + " wins"));
      const margin = pub.skunk === 2 ? " — a double skunk" : pub.skunk === 1 ? " — a skunk" : "";
      banner.appendChild(UI.el("p", null,
        `${pub.scores[seat]}–${pub.scores[opp]} after ${pub.handNumber} hand${pub.handNumber === 1 ? "" : "s"}${margin}.`));
      const rated = UI.el("div", "rated", !online() && game && (game.hinted || root.Local.undos) ?"Hint or Undo used: counted under “with help”, not rated." : "");
      rated.id = "rated-line";
      banner.appendChild(rated);
      bannerSlot.appendChild(banner);
      mid.hidden = true;
      UI.renderPrompt(promptBox, won ? "Nicely played." : "Better luck next deal.", `The game ends the moment someone reaches ${pub.target || 121}.`);
      if (!online()) actionsBox.appendChild(UI.button(game && game.daily ? "New game" : "Play again", "primary", () => {
        const o = Object.assign({}, lastOpts, { muggins });
        delete o.target; delete o.fiveCard;
        Object.assign(o, variantOpts());
        if (o.daily) { delete o.daily; delete o.seed; delete o.day; o.level = level; }
        newGame(o);
      }));
      actionsBox.appendChild(UI.button("Counts", "ghost", () => { infoTab = "counts"; openSheet("This game", buildInfo); }));
      actionsBox.appendChild(UI.button("Menu", "ghost", leaveGame));
      return;
    }

    if (pub.phase === "discard") {
      if (priv.dealt.length === 0) {
        const mine = pub.dealer === seat;
        UI.renderPrompt(promptBox,
          mine ? "Throw two to your crib" : `Throw two to ${pub.names[opp]}'s crib`,
          mine ? "You count the crib, so give it something." : "They count it. Give them as little as you can.",
          hint ? hintLine(hint) : null);
        actionsBox.appendChild(UI.button(
          selected.length === 2 ? "Throw these two" : `Pick ${2 - selected.length} more`,
          "primary",
          () => {
            const r = tx().submit({ type: "discard", cards: selected.slice() });
            if (r && r.ok) { selected = []; hint = null; }
          },
          selected.length !== 2));
        if (!challenge()) actionsBox.appendChild(UI.button("What should I throw?", "ghost small", () => {
          hint = AI.analyseDiscards(priv.hand, pub.dealer === seat, "hard").sort((a, b) => b.value - a.value)[0];
          if (game) game.hinted = true;
          saveGame();   // a reload must not forget it
          if (Profile) Profile.used("hint", online() ? "online" : "g");
          render();
        }));
      } else {
        UI.renderPrompt(promptBox, "Thrown.", `Waiting for ${pub.names[opp]}…`);
      }
      return;
    }

    if (pub.phase === "cut") {
      if (E.other(pub.dealer) === seat) {
        UI.renderPrompt(promptBox, "Cut for the starter", "It counts in every hand, and in the crib.");
        actionsBox.appendChild(UI.button("Cut the deck", "primary", () => tx().submit({ type: "cut" })));
      } else {
        UI.renderPrompt(promptBox, `${pub.names[opp]} is cutting`, "A jack turned up gives you two for his heels.");
      }
      return;
    }

    if (pub.phase === "pegging") {
      if (pub.pegTurn === seat) {
        const legal = priv.hand.filter((c) => pub.pegCount + S.valueOf(c) <= 31);
        UI.renderPrompt(promptBox, "Your turn",
          `The count is ${pub.pegCount}. ` + (legal.length === priv.hand.length ? "Tap a card to play it." : `Only ${legal.length} of your cards fit under 31.`));
      } else {
        UI.renderPrompt(promptBox, `${pub.names[opp]} to play`, thinking ? "Thinking…" : `The count is ${pub.pegCount}.`);
      }
      return;
    }

    if (pub.phase === "show") renderShow(pub, seat);
  }

  function renderShow(pub, seat) {
    const who = pub.showWho, mine = who === seat;
    const what = pub.showLabel === "crib" ? (mine ? "your crib" : `${pub.names[who]}'s crib`) : (mine ? "your hand" : `${pub.names[who]}'s hand`);
    const key = `${pub.handNumber}-${pub.showStep}-${pub.showPending ? "p" : "c"}`;
    const fresh = countView.dataset.key !== key;
    countView.dataset.key = key;

    // the counted cards + starter
    if (fresh) {
      countView.textContent = "";
      const row = UI.el("div", "counted");
      for (const c of pub.showCards) row.appendChild(UI.cardEl(c));
      row.appendChild(UI.el("span", "plus", "+"));
      if (pub.starter != null) row.appendChild(UI.cardEl(pub.starter));
      countView.appendChild(row);
    }

    const order = pub.showStep === 0 ? "The non-dealer counts first." : pub.showStep === 1 ? "Now the dealer." : "And last, the crib.";

    if (pub.showPending) {
      // muggins: you name the total before seeing the breakdown
      if (mine) {
        UI.renderPrompt(promptBox, `Count ${what}`, "Miss any and the computer takes them.");
        const st = UI.el("div", "stepper");
        const val = UI.el("span", "val", String(claimVal));
        const minus = repeatButton("−", () => { claimVal = Math.max(0, claimVal - 1); val.textContent = String(claimVal); });
        const plus = repeatButton("+", () => { claimVal = Math.min(29, claimVal + 1); val.textContent = String(claimVal); });
        minus.setAttribute("aria-label", "One less"); plus.setAttribute("aria-label", "One more");
        st.appendChild(minus); st.appendChild(val); st.appendChild(plus);
        actionsBox.appendChild(st);
        actionsBox.appendChild(UI.button("Claim", "primary", () => {
          const r = tx().submit({ type: "claim", points: claimVal });
          if (r && r.ok) claimVal = 0;
        }));
      } else {
        UI.renderPrompt(promptBox, `Counting ${what}`, order);
      }
      if (fresh) { const ph = UI.el("div", "bd ph"); ph.appendChild(UI.el("div", "bd-none", "Count the cards above.")); countView.appendChild(ph); }
      return;
    }

    let note = null;
    if (pub.showClaim != null && pub.showClaim !== pub.showPoints) {
      note = UI.el("div", "claim-note bad", pub.showClaim < pub.showPoints
        ? `You claimed ${pub.showClaim}: muggins! ${pub.names[E.other(who)]} takes ${pub.showPoints - pub.showClaim}.`
        : `You claimed ${pub.showClaim}; it's ${pub.showPoints}.`);
    }
    UI.renderPrompt(promptBox, `Counting ${what}: ${pub.showPoints}`, order, note);
    actionsBox.appendChild(UI.button(pub.showStep < 2 ? "Continue" : "Next hand", "primary", () => tx().submit({ type: "next", step: pub.showStep, hand: pub.handNumber })));

    if (fresh) {
      const label = pub.showLabel === "crib" ? "The crib" : "The hand";
      const doAnim = animOn() && pub.showItems.length > 0;
      const bd = UI.renderBreakdown(pub.showItems, pub.showPoints, label, doAnim);
      countView.appendChild(bd);
      if (doAnim) countItems(bd, pub.showItems, pub.showPoints);
      else if (pub.showPoints >= 12) fx("ding", { vol: 0.7 });
    }
  }

  /** A − / + button that keeps stepping while held (a 24 shouldn't take 24 taps). */
  function repeatButton(label, step) {
    const b = UI.el("button", "btn", label);
    b.type = "button";
    let t1 = null, t2 = null;
    const stop = () => { clearTimeout(t1); clearInterval(t2); t1 = t2 = null; };
    b.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      stop(); step();
      t1 = setTimeout(() => { t2 = setInterval(step, 90); }, 380);
    });
    for (const ev of ["pointerup", "pointerleave", "pointercancel"]) b.addEventListener(ev, stop);
    b.addEventListener("click", (e) => { if (e.detail === 0) step(); });   // keyboard Enter/Space
    b.addEventListener("contextmenu", (e) => e.preventDefault());
    return b;
  }

  /** "Fifteen two, fifteen four…": light each item and its cards in turn, counting up. */
  function countItems(bd, items, total) {
    const token = ++countToken;
    const rows = Array.from(bd.querySelectorAll(".bd-item"));
    const tot = bd.querySelector(".tot");
    const cardsRow = Array.from(countView.querySelectorAll(".counted .tbl-card"));
    let sum = 0, i = 0;
    const stepMs = Math.round(430 * speed());
    const next = () => {
      if (token !== countToken || !bd.isConnected) return;
      cardsRow.forEach((n) => n.classList.remove("hl"));
      if (i >= rows.length) {
        if (total >= 12) fx("ding", { vol: 0.7 });
        return;
      }
      const it = items[i], row = rows[i];
      row.classList.remove("wait");
      for (const n of cardsRow) if (it.cards.includes(Number(n.dataset.card))) n.classList.add("hl");
      sum += it.points;
      tot.textContent = String(sum);
      fx("chip", { pitch: 1 + i * 0.07, vol: 0.6 });
      if (row.scrollIntoView && row.offsetTop + row.offsetHeight > bd.scrollTop + bd.clientHeight) bd.scrollTop = row.offsetTop - bd.clientHeight + row.offsetHeight;
      i++;
      setTimeout(next, stepMs);
    };
    setTimeout(next, Math.round(260 * speed()));
  }

  /** Keep every count for the review tab (and the "big hand" award). */
  function trackReviews(pub, seat) {
    // "gameover" too: the count that won the game belongs in the list
    if (!game || !(pub.phase === "show" || (pub.phase === "gameover" && pub.showWho != null)) || pub.showPending || pub.starter == null) return;
    const key = pub.handNumber + "-" + pub.showStep;
    if (game.seen[key]) return;
    game.seen[key] = true;
    const who = pub.showWho, mine = who === seat;
    const title = pub.showLabel === "crib" ? (mine ? "your crib" : `${pub.names[who]}'s crib`) : (mine ? "your hand" : `${pub.names[who]}'s hand`);
    game.reviews.push({ hand: pub.handNumber, title, who, cards: pub.showCards.slice(), starter: pub.starter,
      items: pub.showItems.slice(), points: pub.showPoints, claim: pub.showClaim });
    if (mine && pub.showLabel === "hand") game.bestHand = Math.max(game.bestHand, pub.showPoints);
  }

  function finishGame(pub, seat) {
    if (!game || game.recorded) return;
    game.recorded = true;
    const won = pub.winner === seat;
    if (FX) {
      setTimeout(() => {
        try {
          FX.celebrate({ kind: won ? "win" : "lose" });
          if (won && pub.skunk) setTimeout(() => FX.celebrate({ kind: "big", at: $("pegboard") }), 900);
        } catch (e) { /* ignore */ }
      }, 450);
    }
    if (!Profile) return;
    const log = CP.details({ pub, seat, reviews: game.reviews, pegged: game.pegged, firstDealer: game.firstDealer, partial: game.partial });
    if (online()) { Profile.recordResult({ mode: "online", level: null, won, score: log.score, log: Object.assign(log, { slot: "online" }) }); paintMe(); return; }   // not rated
    const helped = game.hinted || root.Local.undos > 0;
    const res = CP.result({ pub, seat, level: lastOpts.level, helped, daily: game.daily, muggins: game.muggins, bestHand: game.bestHand });
    if (game.daily) res.date = game.day;
    res.log = log;
    const out = Profile.recordResult(res);
    const line = $("rated-line");
    if (line && out && out.elo) line.textContent = `Rating ${out.elo.after} (${out.elo.change >= 0 ? "+" : ""}${out.elo.change}).`;
    paintMe();
  }

  /** The one-line discard recommendation. */
  function hintLine(best) {
    const line = UI.el("div", "hint");
    line.textContent =
      `Throw ${best.throw.map(S.cardName).join(" and ")}: keeps ` +
      `${best.keep.map(S.cardName).join(" ")}, worth ${best.expected.toFixed(1)} on average` +
      `, crib ${best.crib.toFixed(1)}.`;
    return line;
  }

  // ------------------------------------------------------------ card taps
  function cardFromEvent(e) {
    const node = e.target.closest(".tbl-card");
    if (!node || !node.dataset.card || !node.classList.contains("playable")) return null;
    return Number(node.dataset.card);
  }

  yourHand.addEventListener("click", (e) => {
    const card = cardFromEvent(e);
    if (card == null || !current) return;
    const { pub, priv, seat } = current;
    if (pub.phase === "discard" && priv.dealt.length === 0) {
      const at = selected.indexOf(card);
      if (at >= 0) selected.splice(at, 1);
      else if (selected.length < 2) selected.push(card);
      else { selected.shift(); selected.push(card); }
      fx("cardFlip", { vol: 0.5 });
      render();
      return;
    }
    if (pub.phase === "pegging" && pub.pegTurn === seat) tx().submit({ type: "play", card });
  });
  yourHand.addEventListener("keydown", (e) => {
    const node = e.target.closest && e.target.closest(".tbl-card");
    if (node && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); node.click(); }
  });

  // A new version may reload the page by itself only when nothing would be lost: on the menu with no saved
  // game, or on a finished game against the computer. Never in or near an online room, or with anything open.
  if (root.PWA) root.PWA.safeToReload = () => {
    if (online() || netBusy || (root.Net && root.Net.active) || lsGet("online.cribbage")) return false;
    if (document.querySelector("#sheet-back, .dialog-back, .pf-ov") || (Profile && Profile.isOpen && Profile.isOpen())) return false;
    const a = document.activeElement;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return false;
    if (current) return current.pub.winner !== null && Date.now() > finaleUntil;
    return !readSave();
  };

  // ------------------------------------------------------------------ boot
  const savedLevel = lsGet(LEVEL_KEY);
  if (savedLevel && ["easy", "medium", "hard"].includes(savedLevel)) level = savedLevel;
  pressLevel();
  // a reload mid-game puts this phone back in its online room (only if it was in one)
  if (root.Net) root.Net.resume().then((ok) => {
    if (Profile) Profile.settle(!!lsGet("online.cribbage"), "online");   // the room can't be picked up any more
    const s = root.Net.snap; if (ok && s && s.status === "lobby") openSheet("Play a friend online", buildOnline); });

  root.App = { showScreen, confirm: appConfirm, get current() { return current; }, get game() { return game; }, newGame, board };
})(typeof self !== "undefined" ? self : this);
