/** the market a journey can trade in: the one that trades with the least open interest, as the market list shows it. `node room.mjs`: prints its address */
import { chromium } from "@playwright/test";
const base = process.env.LEAN_E2E_BASE_URL, host = process.env.LEAN_E2E_HOSTMAP ? [`--host-resolver-rules=MAP ${new URL(base).hostname} 127.0.0.1`] : [];
const b = await chromium.launch({ executablePath: process.env.LEAN_E2E_CHROMIUM, args: host }), p = await b.newPage({ viewport: { width: 1440, height: 1000 }, ignoreHTTPSErrors: true });
try {
  await p.goto(`${base}/markets`); await p.getByTestId("lean-market-row").first().waitFor({ timeout: 90_000 });
  // each goes away with its press, so the next one is always the first
  for (const more = p.getByRole("button", { name: /Show \d+ more market/ }); await more.count(); ) await more.first().click();
  await p.waitForTimeout(1_000);
  const rows = await p.locator("[data-market]").evaluateAll((l) => l.map((r) => ({ at: r.getAttribute("data-market"), live: (r.getAttribute("data-group") ?? "live") === "live", cells: [...r.children].map((c) => c.innerText.replace(/\s+/g, " ").trim()) })));
  const head = await p.locator("[role=columnheader], th").allInnerTexts(), i = head.findIndex((h) => /open interest/i.test(h)), state = head.findIndex((h) => /^state/i.test(h));
  if (process.env.ROOM_DEBUG) console.error(JSON.stringify({ head, rows }, null, 1));
  const usd = (t) => { const m = /\$([\d.]+)([KM]?)/.exec(t ?? ""); return m ? Number(m[1]) * ({ K: 1e3, M: 1e6 }[m[2]] ?? 1) : 0; };
  const best = rows.filter((r) => r.live && /trading/i.test(r.cells[state] ?? "")).sort((a, c) => usd(a.cells[i]) - usd(c.cells[i]))[0]; if (!best || i < 0) throw new Error(`no live market, or no such column: ${head.join(" | ")}`);
  console.log(best.at);
} finally { await b.close(); }
