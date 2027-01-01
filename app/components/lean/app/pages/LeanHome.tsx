/**
 * The start page on the Lean engine: what this is in one sentence, two ways on, and the markets at once. It paints from the server's HTML (the list follows), and it is
 * less than a screen and a half.
 */
import Image from "next/image";
import Link from "next/link";
import { getNetwork } from "@/lib/config";
import { ButtonLink, Icon, ring } from "../../kit";
import { LeanHomeMarkets } from "../pages";

/** every line is true for the Lean programs (no seeded insurance, no admin key on a market, three feeds) */
const WHY = [
  { title: "Each market pays for itself", body: "A market pays only from its own money. If its losing side cannot pay, winners there may get only part of their gain." },
  { title: "Margins fixed at launch", body: "A market's margins, trading fee and spread are set at launch. How much leverage it allows and how large it can get follow its vault." },
  { title: "Launch a market yourself", body: "Open a leveraged market on a Solana token with a deep enough trading pool. No listing committee, no gatekeeper." },
  { title: "Devnet, not real money", body: "This site runs on Solana devnet with test USDC, free from the faucet. It is not audited, and test markets can be reset at any time." },
];
const HOW = [
  { title: "Connect & fund", body: "Connect a devnet wallet and claim test USDC from the faucet: one click, no signup." },
  { title: "Pick a market", body: "Trade any live market, launch your own for a Solana token, or stake in a market's insurance fund." },
  { title: "Go long or short", body: "Real market prices, open liquidation rules. Each market shows its leverage limit." },
];
const Points = ({ items }: { items: readonly { title: string; body: string }[] }) => (
  <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-4">
    {items.map((p) => <div key={p.title} className="rounded-panel bg-panel p-3"><h3 className="mb-1 font-semibold text-ink">{p.title}</h3><p className="text-soft">{p.body}</p></div>)}
  </div>
);
/** opens without a script */
const More = ({ title, items }: { title: string; items: readonly { title: string; body: string }[] }) => (
  <details className="group border-t border-line last:border-b">
    <summary className={`flex min-h-10 cursor-pointer select-none list-none items-center gap-1.5 rounded-[3px] font-semibold text-ink hover:text-act [&::-webkit-details-marker]:hidden ${ring}`}><Icon name="right" size={14} className="transition-transform duration-[120ms] group-open:rotate-90 motion-reduce:transition-none" />{title}</summary>
    <div className="pb-3"><Points items={items} /></div>
  </details>
);

export function LeanHome() {
  const devnet = getNetwork() === "devnet";
  return (
    <div data-testid="lean-home" data-engine="lean" className="mx-auto flex w-full max-w-[1200px] flex-col gap-1 px-1 pb-6">
      <section className="grid items-end gap-x-8 px-3 pb-4 pt-6 sm:pt-10 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0">
          <h1 className="max-w-[20ch] text-balance font-display text-3xl font-semibold text-ink sm:text-4xl lg:text-5xl lg:leading-[1.1]">
            Trade Solana tokens with leverage, or launch a market for one.
          </h1>
          <div className="mt-5 grid gap-2 sm:flex">
            <ButtonLink href="/trade" kind="act" size="l" data-testid="landing-trade">{devnet ? "Start trading with test money" : "Start trading"}</ButtonLink>
            <ButtonLink href="/create" size="l" data-testid="landing-launch">Launch a market</ButtonLink>
          </div>
          <p data-testid="landing-creator-line" className="mt-3 max-w-[60ch] text-soft">A market you launch pays you a share of its fees when it is traded, and traders can win all of the vault you put into it.</p>
          {devnet ? (
            <p data-testid="landing-devnet-line" className="mt-3 max-w-[60ch] text-soft">
              Test USDC and SOL are free. Nothing here is real money. <Link href="/try" data-testid="landing-try-link" className="-my-2.5 inline-block py-2.5 text-act hover:underline">How to try it</Link>
            </p>
          ) : null}
        </div>
        <Image src="/landing/char-markets.webp" unoptimized width={1626} height={369} priority alt="" aria-hidden="true" className="pointer-events-none -mb-6 h-auto w-full max-lg:hidden" />
      </section>
      <div className="flex items-baseline justify-between gap-3 px-3">
        <h2 className="text-lead font-semibold text-ink">Live markets</h2>
        <Link href="/markets" data-testid="landing-all-markets" className="-my-2.5 py-2.5 text-act hover:underline">All markets</Link>
      </div>
      <LeanHomeMarkets onboard />
      {/* what a person should know before money is at stake, closed until it is asked for */}
      <section className="px-3 pt-6">
        <h2 className="sr-only">About Percolator</h2>
        <More title="Why it's different" items={WHY} />
        <More title="How it works" items={HOW} />
      </section>
    </div>
  );
}
