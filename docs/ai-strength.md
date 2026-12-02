# Cribbage computer strength (2026-12 pass)

## 1. What "perfect" means here
Cribbage is a two-player game of chance with hidden cards, so "perfect" is not one fixed line of play: it is the strategy that gives the **highest chance of winning the game** from every position, using only what that seat can see. Nobody has solved it. The closest published work is the Orbitals project, a distributed computation of the dealer's win chance from every pair of scores, with each hand's discard and play worked out by game theory (mixed strategies where needed) and fed backwards from 121.

Three parts of it are exactly computable on a phone:
- **The discard's hand value**: all 15 keeps × all 46 possible cuts (exact, ~1 ms).
- **The crib**: exact over the opponent's likely throws and the 13 cut ranks once there is a table of how a sound opponent throws (built offline).
- **The board**: the chance of winning from every pair of scores at the start of a deal (121 × 121 table, 29 KB), worked backwards from 121 in the real counting order (heels, pegging, non-dealer's hand, dealer's hand, crib).

The part that is not exact is the play (pegging) under hidden cards: a true equilibrium needs information-set search. Phones can afford a sampled search of the opponent's possible hands (as here); full counterfactual-regret or information-set MCTS solutions are research-sized.

## 2. Method tried (NOT shipped: no measurable gain, see 4)
The experimental Hard (`js/ai-hard.js` + generated `js/ai-data.js`, both switched off and not loaded by the page) plays **for the game, not for points**:
1. **Discard**: exact hand over 46 cuts; the crib from how a sound opponent throws (separate tables for a dealer and a non-dealer, found by fixed-point self-play) with the cards it holds removed; then, given the scores, the throw with the best chance of winning on the board table (the whole spread of outcomes, not just the average).
2. **Pegging**: it imagines the opponent's hand 32 times. Each imagined hand is six cards dealt from what it can't see, thrown the way a sound player throws, and kept only if it fits what the opponent has shown (cards played and every "go": a go at 24 means every card left is 8 or more). For each it plays the rest of the pegging out with alpha-beta (both sides best), counts the imagined hands and crib, and reads the board table.
3. Easy and Medium are unchanged.

Why: the old Hard already did exact discards and a sampled whole-play pegging search for points. What it lacked was (a) role-aware crib values, (b) inference about the opponent's hand, and (c) any sense of board position, which the Cribbage Pro data and the Orbitals tables show matters most near the end ("the wave every 26 points"). (c) changes win rate more than point margin, so win rate is the measure.

## 3. Sources
- Orbitals, how the dealer win-percentage table is computed: https://orbitals.com/cp/calc/details.html
- Cribbage Pro blog, board position and the dealer win chart: https://blog.cribbagepro.net/2012/11/cribbage-strategy-and-board-position.html
- Cribbage Pro blog, calculating odds of winning from game data: https://blog.cribbagepro.net/2022/04/calculating-odds-of-winning-cribbage.html
- Kelly (Memorial University, honours thesis), MCTS variants for cribbage; single-observer information-set MCTS beats determinized MCTS: https://www.cs.mun.ca/~dchurchill/publications/pdf/theses/RichardKelly_Thesis_Honours.pdf
- University of Helsinki thesis on discard (reinforcement learning, minimax) and the cost of ignoring the play: https://core.ac.uk/download/224636035.pdf
- Yale CSEC project, counterfactual regret minimization for cribbage: https://csec.yale.edu/node/74
- HALSCRIB (1987), switching offense/defense by score gap: https://discmaster.textfiles.com/file/4599/All%20Fritz.zip/All%20Fritz/FILES/GAME_CGA/CRIBBAGE.LZH/HALSCRIB.TXT
- No source found with a published win rate for a strong cribbage program against humans or other programs.

## 4. Measured (2026-12-01, laptop at 100% CPU, fixed work budgets)
Tools: `tools/arena.js` (whole games, mirrored pairs: same cards, seats swapped), `--late` (both pegs start in the last 45 points, where board play matters), `tools/deal-lab.js` (points per deal, one deal at a time, mirrored; low noise), `tools/arena-sum.js` (pools runs). Baseline = `test/baseline/ai.js`, the Hard of commit b1a9f9e.

| Test | Games / deals | Result (A vs old Hard) |
|---|---|---|
| Fairness: old vs old, whole games | 500 | 49.6% ±2.4 |
| Fairness: old vs old, late starts | 800 | 49.5% [48.4, 50.6] |
| Experimental Hard, all on, whole games | 1,500 | **49.9% [48.3, 51.4]**, margin −1.39 pts/game |
| Experimental Hard, late starts | 2,000 | 50.5% [49.6, 51.5] |
| Same, board table off (points only) | 2,000 | 49.4% [48.6, 50.2] |
| Board-table discard + old pegging, late | 1,000 | 50.5% [49.2, 51.8] |
| New pegging only, points per deal | 1,500 deals | −0.05 ±0.07 |
| New discard only, points per deal | 1,500 deals | +0.02 ±0.08 |
| Old pegging search with 120 samples (was 24) | 1,000 deals | +0.06 ±0.08 |
| New pegging, 128 worlds + opponent-play weighting | 1,000 deals | +0.01 ±0.10 |
| Old search, opponent replies softened (it can't see my cards) | 1,200 deals | 0.00 ±0.07 |
| **Ceiling check (measurement only): old search told the opponent's real hand** | 1,200 deals | **+1.31 ±0.07** pegging pts/deal |

How much the hidden hand can be guessed (`tools/infer-check.js`, share of the opponent's hidden cards whose rank appears in an imagined hand): random 20.0%, sound-player throw model 23.1%, plus weighting by the opponent's own plays 23.7%.

Speed of the experimental Hard (`tools/time-hard.js`, fastest of 3, loaded laptop): discard median 25 ms, worst 320 ms; pegging median 0.8 ms, worst 24 ms.

**Verdict:** the old Hard is already at the ceiling of what sampled ("determinized") search plus exact discards can reach; every honest variant tried is within ±0.1 point per deal and ±1.5% win rate of it. Knowing the opponent's cards is worth 1.3 points a deal, but almost none of that is recoverable from what a player can see (guess rate 20% → 24%). The one real effect is the board table in the endgame (+1.1% win rate vs the same brain without it, late starts), which is offset by small losses elsewhere. Nothing shipped to the page; `test/same-as-baseline.test.js` proves the page's computer is unchanged.

## 5. Next step toward perfect
1. **Board table on top of the old Hard only** (the one positive signal): old pegging search with the board table at its leaves, and the board-table discard only when either player is within ~30 of the end. Needs ~4,000 late-start games to confirm a ~1% gain.
2. **Information-set search for the play** (Kelly's single-observer ISMCTS, or nested sampling where the opponent's replies are chosen without seeing my cards). Costly on a phone; run in a Web Worker.
3. **Counterfactual regret minimization on pegging subgames** (Yale project) offline, shipped as tables for the common 4-card-vs-4-card leads.
4. A truly perfect player needs Orbitals-style game-theoretic play from every board position (mixed strategies); not reachable at phone speed today.
