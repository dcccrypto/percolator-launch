# Resting orders: app notes (25 Dec)

Branch `resting-orders-1225-app`, on top of longtail/app-1224 @ 15a5bbf09 (merged). Visible redesign: yes (new Orders tab, TP/SL dialog, Limit mode on the ticket, dashed chart lines).

Files: new `components/lean/addons/resting/*`, `lib/engine/addons/seat/resting*.ts`, `plans-resting.ts`, `hooks/lean/addons/useResting.ts`, preview `app/dev-preview/resting/*`. Edits to existing files are additive: SeatTicket (Market/Limit switch, TP/SL fold), LeanTrade (Orders tab, chart lines), shared.tsx (TP/SL button next to Close), LeanChart/TradingChart (`restingLines`), useSeat (`keysOf` exported).

Shots in `shots/`, 1440 and 390 px: panel-{waiting,reached,filled,cancelled,away,empty,ten,sign}, dialog, dialog-typed, ticket, all, chart, chart-reached.
- They come from the fixture preview `/dev-preview/resting?state=..&part=..` (needs NEXT_PUBLIC_DEV_PREVIEW=1). Not the live trade page: that needs a wallet and a seat. The wiring of the page (tab, row button, ticket) is covered by the component tests only.
- The candles in the chart shots are made up in the preview page (a data provider of its own); the lines and labels are the real code (`lib/tv/lean/resting-lines.ts`, drawn by the plain chart here and by the same reconciler on TradingView). The TP line (36) is outside the price range of the shot.
- The 390 px full-page shot shows the fixed bottom nav in the middle: a full-page screenshot artifact.
- Dev-preview shows a Next hydration warning from the shared Modal (portal). Not from this change.

Said honestly in the app: "A stop is not a guarantee" (row, panel and dialog); "if our servers are away they do not fire" (panel notes, away banner, ticket); the order ends with the position, the key or the seat; "How this works" gives the confirm rule in plain words.

Tests: resting-desk, resting-ui, resting-wire (replays the servers' real messages, `fixtures/resting-wire-golden.json` written by companions e2e/resting-hook.ts): 73 pass at --maxWorkers=1. Full app suite: evidence/app-suite.log.

Not done / known:
- Closing a position in the app does not cancel its stops at once; the hook cancels them with the key when the position is gone from the seat view (untested path). The servers end them anyway (reason: position).
- Live end-to-end with real servers and a real wallet: not run.
