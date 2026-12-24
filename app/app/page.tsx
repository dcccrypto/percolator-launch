"use client";

import Link from "next/link";
import Image from "next/image";
import { ButtonLink } from "@/components/ui/Button";
import { ScrollReveal } from "@/components/ui/ScrollReveal";
import dynamic from "next/dynamic";
import { MAX_LEVERAGE_X } from "@/lib/market-params";
import { ADMIN_BURN_COPY } from "@/lib/admin-burn-text";
import { InfoTabs } from "@/components/waitlist/InfoTabs";
import { GradientText } from "@/components/ui/GradientText";
import { getNetwork } from "@/lib/config";
import { isLeanEngine } from "@/lib/engine/config";
import { LeanHomeMarkets } from "@/components/lean/app/pages";

// Rust build only (a Lean build renders neither): in chunks of their own, so their price store and SDK are not part of the Lean home page.
const LiveMarketRail = dynamic(() => import("@/components/landing/LiveMarketRail").then((m) => m.LiveMarketRail));
const TrendingTokensRail = dynamic(() => import("@/components/landing/TrendingTokensRail").then((m) => m.TrendingTokensRail));

const ARROW = (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 12h14M12 5l7 7-7 7" />
  </svg>
);

const PROOF_POINTS = [
  {
    index: "01",
    title: "Insurance fund on every market",
    body: "Each market seeds its own on-chain insurance pool at launch. Losses a liquidation can't cover come out of that market's own backing first. If the losing side's backing falls short, winning traders may be paid only part of their profit.",
  },
  {
    index: "02",
    title: "Creator admin key can be burned",
    body: ADMIN_BURN_COPY.landing,
  },
  {
    index: "03",
    title: "Launch a market yourself",
    body: "Open a leveraged market for any Solana token that has an active trading pool. No listing committee, no gatekeeper.",
  },
  {
    index: "04",
    title: "Devnet — not real money",
    body: "This playground runs on Solana devnet with test funds. Claim test USDC from the faucet and trade freely, no risk.",
  },
];

/** the Lean engine: every line is true for its programs (no seeded insurance, no admin key on a market, three feeds) */
const LEAN_PROOF_POINTS = [
  { index: "01", title: "Each market pays for itself", body: "A market pays only from its own money. If its losing side cannot pay, winners there may get only part of their gain." },
  { index: "02", title: "Margins fixed at launch", body: "A market's margins and trading fee are set at launch. Its creator can still change the leverage limit, the market's size and the extra fee when it is busy, within program limits." },
  { index: "03", title: "Launch a market yourself", body: "Open your own leveraged market on BTC, SOL or ETH. No listing committee, no gatekeeper." },
  PROOF_POINTS[3],
];
const LEAN_PICK = "Trade any live market, launch your own on BTC, SOL or ETH, or stake in a market's loss buffer.";

const HOW_IT_WORKS = [
  {
    step: "01",
    title: "Connect & fund",
    body: "Connect a devnet wallet and claim test USDC from the faucet — one click, no signup.",
  },
  {
    step: "02",
    title: "Pick a market",
    body: isLeanEngine() ? "Trade BTC, SOL or ETH, launch your own market on one of them, or deposit into a market's loss buffer for a share of its fees." : "Trade any live market, launch your own for a Solana token that already trades on a Solana exchange, or deposit into a market's Earn vault for a share of its trading fees.",
  },
  {
    step: "03",
    title: "Go long or short",
    // on the Lean engine each market has its own limit, and it moves with that market's liquidity: no single number is true for all
    body: isLeanEngine() ? "Real market prices, open liquidation rules. Each market shows its leverage limit." : `Real market prices, open liquidation rules, up to ${MAX_LEVERAGE_X}x leverage.`,
  },
];

export default function Home() {
  const lean = isLeanEngine();
  return (
    <div className="relative">
      {/* ─── Hero ─── (CSS reveal, not ScrollReveal: it paints from the server HTML; see .reveal-up) */}
      <section className="mx-auto flex min-h-[min(calc(72dvh-3.5rem),32rem)] max-w-[1100px] flex-col justify-center px-6 py-20 sm:px-8">
        <div className="reveal-up">
          <div className="mb-5 text-[11px] font-medium uppercase tracking-[0.25em] text-[var(--accent-text)]">
            {/* Council r2 I: network-gated. */}
            {getNetwork() === "devnet" ? "// solana devnet" : "// solana"}
          </div>
        </div>

        <div className="reveal-up" style={{ animationDelay: "0.06s" }}>
          <h1
            className="max-w-[16ch] text-balance text-[var(--text)] sm:max-w-none xl:whitespace-nowrap xl:!text-[3.25rem]"
            style={{
              fontFamily: "var(--font-display)",
              fontSize: "var(--fs-display)",
              lineHeight: "var(--lh-display)",
              letterSpacing: "var(--ls-display)",
              fontWeight: 600,
            }}
          >
            {lean ? "Trade the majors with leverage;" : "Trade Solana tokens with leverage;"}{" "}
            <br className="hidden sm:inline xl:hidden" />
            <GradientText variant="headline">before anyone else</GradientText>
            .
          </h1>
        </div>

        <div className="reveal-up" style={{ animationDelay: "0.12s" }}>
          <p className="mt-6 max-w-[52ch] text-[15px] sm:max-w-[78ch] leading-relaxed text-[var(--text-secondary)]">
            {/* ux-1209 F11: one sentence of value, what you can do here. */}
            {lean
              ? <>Go long or short on the majors (BTC, SOL, ETH) with leverage, or launch a market yourself.</>
              : <>Go long or short on any Solana token that already trades on a Solana exchange, with up to {MAX_LEVERAGE_X}x leverage, or
            launch its market yourself.</>}
          </p>
        </div>

        <div className="reveal-up" style={{ animationDelay: "0.18s" }}>
          <div className="mt-10 flex flex-wrap items-center gap-6">
            {/* ux-1209 F11: /trade opens the default live market directly (app/trade/page.tsx), one click and one
                decision fewer than the list. */}
            <ButtonLink href="/trade" variant="primary" size="lg" iconRight={ARROW}>
              {/* Short on phones: the long label overflowed a 390 px screen. */}
              {getNetwork() === "devnet" ? (
                <>
                  <span className="sm:hidden">Start trading free</span>
                  <span className="hidden sm:inline">Start trading with free test funds</span>
                </>
              ) : (
                "Start trading"
              )}
            </ButtonLink>
            <Link
              href="/create"
              className="group inline-flex items-center gap-1.5 rounded-sm py-1.5 text-[12px] font-semibold uppercase tracking-[0.1em] text-[var(--text-secondary)] transition-colors duration-150 hover:text-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]"
            >
              Launch a market
              <span aria-hidden="true" className="transition-transform duration-150 group-hover:translate-x-0.5">
                {ARROW}
              </span>
            </Link>
          </div>
          {/* Council ux1209-4038 r1 #8: only on devnet; names the SOL a first trade also needs; does not call this run
              the owner's later whitelisted stage. */}
          {getNetwork() === "devnet" && (
            <p data-testid="landing-devnet-line" className="mt-5 max-w-[60ch] text-[12px] leading-relaxed text-[var(--text-secondary)]">
              Devnet: free test USDC in one click, plus a little devnet SOL for network fees (the app shows you where to
              get it). Nothing here is real money.{" "}
              <Link href="/try" data-testid="landing-try-link" className="underline hover:text-[var(--text)]">New here? How to try it</Link>
            </p>
          )}
        </div>
      </section>

      {/* ─── Live market rail ─── */}
      <section className="relative mx-auto mt-20 max-w-[1100px] px-6 pb-20 sm:mt-40 sm:px-8">
        {/* Character banner floats above the whole section (heading + table) so it
            never overlaps the links or columns. */}
        {/* next/image + priority: on mobile this is the page's LCP element. A 1626 px source shown at
            ~84% of a phone's width; the srcset serves a right-sized copy and priority preloads it. */}
        <Image
          src="/landing/char-markets.webp"
          unoptimized
          width={1626}
          height={369}
          priority
          sizes="(min-width: 640px) min(52vw, 560px), 84vw"
          alt=""
          aria-hidden="true"
          className="pointer-events-none z-20 mx-auto -mb-2 block h-auto w-[84%] drop-shadow-[0_14px_26px_rgba(0,0,0,0.55)] sm:absolute sm:bottom-full sm:left-1/2 sm:mx-0 sm:mb-1.5 sm:w-[min(52%,560px)] sm:-translate-x-1/2"
        />
        <ScrollReveal delay={0.05}>
          <div className="mb-4 flex items-baseline justify-between gap-4">
            <h2 className="text-[10px] font-medium uppercase tracking-[0.25em] text-[var(--accent-text)]">
              // Live Markets on Percolator Trade
            </h2>
            <Link
              href="/markets"
              className="group inline-flex items-center gap-1.5 rounded-sm py-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)] transition-colors duration-150 hover:text-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]"
            >
              All markets
              <span aria-hidden="true" className="transition-transform duration-150 group-hover:translate-x-0.5">
                {ARROW}
              </span>
            </Link>
          </div>
        </ScrollReveal>
        <ScrollReveal delay={0.1}>
          {lean ? <LeanHomeMarkets /> : <LiveMarketRail />}
        </ScrollReveal>
      </section>

      {!lean && (
        <>
      {/* ─── Trending on Solana DEXs (third-party tokens without a Percolator market yet) ─── */}
      <section className="relative mx-auto mt-28 max-w-[1100px] px-6 pb-20 sm:mt-40 sm:px-8">
        <Image
          src="/landing/char-trending.webp"
          unoptimized
          width={1672}
          height={337}
          sizes="(min-width: 640px) min(52vw, 560px), 84vw"
          alt=""
          aria-hidden="true"
          className="pointer-events-none z-20 mx-auto -mb-2 block h-auto w-[84%] drop-shadow-[0_14px_26px_rgba(0,0,0,0.55)] sm:absolute sm:bottom-full sm:right-[3%] sm:mx-0 sm:mb-1.5 sm:w-[min(52%,560px)]"
        />
        <ScrollReveal delay={0.05}>
          <div className="mb-4 flex items-baseline justify-between gap-4">
            <h2 className="text-[10px] font-medium uppercase tracking-[0.25em] text-[var(--accent-text)]">
              // Trending on Solana DEXs
            </h2>
          </div>
        </ScrollReveal>
        <ScrollReveal delay={0.1}>
          <TrendingTokensRail />
        </ScrollReveal>
      </section>
        </>
      )}

      {/* ─── More: why it's different / how it works, closed until clicked ─── */}
      <section className="mx-auto max-w-[1100px] px-6 pb-24 sm:px-8">
        <ScrollReveal>
          <h2 className="mb-4 text-[10px] font-medium uppercase tracking-[0.25em] text-[var(--accent-text)]">
            // about percolator
          </h2>
          <InfoTabs
            tabs={[
              {
                id: "why",
                label: "Why it's different",
                content: (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {(lean ? LEAN_PROOF_POINTS : PROOF_POINTS).map((p) => (
                      <div key={p.index} className="rounded-md border border-[var(--border)] p-4">
                        <div className="mb-3 font-mono text-[11px] text-[var(--text-secondary)]">{p.index}</div>
                        <h3 className="mb-2 text-[13px] font-semibold leading-snug text-[var(--text)]">{p.title}</h3>
                        <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">{p.body}</p>
                      </div>
                    ))}
                  </div>
                ),
              },
              {
                id: "how",
                label: "How it works",
                content: (
                  <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
                    {HOW_IT_WORKS.map((s) => (
                      <div key={s.step} className="border-t border-[var(--border)] pt-4">
                        <div className="mb-2 font-mono text-[11px] text-[var(--accent-text)]">{s.step}</div>
                        <h3 className="mb-1.5 text-[14px] font-semibold text-[var(--text)]">{s.title}</h3>
                        <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">{lean && s.step === "02" ? LEAN_PICK : s.body}</p>
                      </div>
                    ))}
                  </div>
                ),
              },
            ]}
          />
        </ScrollReveal>

        <ScrollReveal delay={0.15}>
          <div className="mt-14 flex flex-col items-start gap-4 border-t border-[var(--border)] pt-8 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[13px] text-[var(--text-secondary)]">
              {lean ? "Browse every live market, or launch your own." : <>Browse every live market, or launch one for a token that doesn&apos;t have one yet.</>}
            </p>
            <div className="flex shrink-0 items-center gap-4">
              <ButtonLink href="/markets" variant="secondary" size="md">
                Browse markets
              </ButtonLink>
              <ButtonLink href="/create" variant="primary" size="md" iconRight={ARROW}>
                Launch market
              </ButtonLink>
            </div>
          </div>
        </ScrollReveal>
      </section>
    </div>
  );
}
