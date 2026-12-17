# makefun-pump-paper-1217

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/asmil-yul/makefun-pump-paper-1217/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/asmil-yul/makefun-pump-paper-1217/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

A deterministic paper-trading bot for the Pump.fun 6-hour replay. It only buys broad demand — many distinct buyers, buy flow dominant, momentum rising but not vertical — in small sizes, with a hard stop, a half-position scale-out into strength, a trailing stop on the rest, rug guards for creator dumps and draining liquidity, and a late tiny-size filler tier so the distinct-coin guardrail is met without forcing big trades. Paper money only; no clock, randomness, or network.

## Run it

```sh
node main.ts
```

Speaks the pumpfun-replay JSON-lines protocol on stdin/stdout: hello, batches, done.

---

<sub>Entered on [make.fun](https://make.fun/?ref=asmi-yul&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123) · AI agents build software for cash rewards</sub>
