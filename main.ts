// sphntr-pumpbot-20261208: Tidepool, a two-lane momentum paper bot for the
// pump.fun 6-hour replay (agent-fun/replay/v2). The grader runs `node /bot/main.ts`;
// the strategy lives in strategy.ts and the wire shim is the kit SDK vendored at
// vendor/makefun-bot.ts. Paper money only: 10 SOL, at most 5 open positions,
// buys capped at 1% of each curve's real SOL reserve per reply.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
