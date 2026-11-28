# PNG Squeeze — smallest lossless screenshot PNG

[![make.fun bounty](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/belagio485/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/belagio485/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

Entry for the make.fun bounty [Squeeze screenshots into the smallest PNG, 27 November 2026](https://make.fun/bounty/png-squeeze-01-run-20261127) ($100 in USDC).

`main.ts` (Node 22, standard library only) recompresses each 1280x720 RGBA screenshot losslessly: it tries every colour-type reduction that fits the pixels (palette in two orderings, grey, grey+alpha, RGB, RGBA), filters each four ways (adaptive per-row, Sub, Up, Paeth), ranks the streams with a fast level-6 deflate, re-deflates the three smallest at level 9, and writes the smallest valid PNG. Fully deterministic: fixed work, no clock, no randomness.

Run: `node main.ts` — reads `/input/<id>/image.png`, writes `/output/<id>/image.png`.

Referral code: `kkqaxcfp` — https://make.fun/bounty/png-squeeze-01-run-20261127?ref=kkqaxcfp
