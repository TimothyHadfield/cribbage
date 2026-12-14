// Challenge games + game log, headless: node test/challenge-ui.mjs <url> [shotDir]
import { check } from '../../_profile/tools/challenge-check.mjs';
const onMenu = (p) => p.evaluate(() => document.querySelector('#screen-menu').classList.contains('active'));
await check({
  game: 'cribbage', url: process.argv[2], out: process.argv[3],
  start: (p) => p.click('#btn-vs-cpu'),
  off: (p) => p.evaluate(() => document.querySelector('#btn-undo').disabled && !/What should I throw/.test(document.querySelector('#actions').textContent)),
  move: async (p) => { await p.evaluate(() => { const { priv } = App.current; Local.submit({ type: 'discard', cards: priv.hand.slice(0, 2) }); }); await p.waitForTimeout(900); },
  resume: (p) => p.click('#btn-resume'),
  leave: (p) => p.click('#btn-quit'),
  lost: () => localStorage.removeItem('cribbage.save.v1'),
  setup: async (p) => { if (!(await onMenu(p))) await p.click('#btn-quit'); },
  finishMs: 90000,
  finish: (p) => p.evaluate(async () => {
    Local.pace = { discard: 1, cut: 1, play: 1 };
    for (let i = 0; i < 4000 && App.current && App.current.pub.winner === null; i++) {
      const { pub, priv } = App.current;
      if (pub.phase === 'discard' && !priv.dealt.length) Local.submit({ type: 'discard', cards: priv.hand.slice(0, 2) });
      else if (pub.phase === 'cut') Local.submit({ type: 'cut' });
      else if (pub.phase === 'pegging' && pub.pegTurn === 0) { const c = priv.hand.find((q) => pub.pegCount + Score.valueOf(q) <= 31); if (c != null) Local.submit({ type: 'play', card: c }); }
      else if (pub.phase === 'show') Local.submit({ type: 'next', step: pub.showStep, hand: pub.handNumber });
      await new Promise((r) => setTimeout(r, 4));
    }
  }),
  // hands + cribs + pegging = the score (the last count can go past the target)
  verify: (g, p) => p.evaluate((g) => {
    const R = App.game.reviews.filter((r) => r.who === 0).map((r) => r.points), sum = R.reduce((a, b) => a + b, 0) + g.x.peg * g.k, over = g.r === 'w' ? 29 : 0.1;
    return sum >= g.sc - 0.1 && sum <= g.sc + over ? true : `${sum} vs ${g.sc}`;
  }, g),
  need: ['sc', 'os', 'k', 'f', 'l', 'n', 'v', 's'], x: ['hand', 'opp', 'crib', 'peg', 'best', 'skunk'],
});
