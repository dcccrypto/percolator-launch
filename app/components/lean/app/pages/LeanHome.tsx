/**
 * The start page on the Lean engine: what this is in one sentence, two ways on, and the markets at once. It paints from the server's HTML (the list follows), and it is
 * less than a screen and a half.
 */
import Image from "next/image";
import Link from "next/link";
import { getNetwork } from "@/lib/config";
import { ButtonLink } from "../../kit";
import { LeanHomeMarkets } from "../pages";

export function LeanHome() {
  const devnet = getNetwork() === "devnet";
  return (
    <div data-testid="lean-home" data-engine="lean" className="mx-auto flex w-full max-w-[1200px] flex-col gap-1 px-1 pb-6">
      <section className="grid items-end gap-x-8 px-3 pb-4 pt-6 sm:pt-10 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0">
          <p className="mb-2 text-label font-semibold uppercase tracking-[0.2em] text-act">{devnet ? "// solana devnet" : "// solana"}</p>
          <h1 className="max-w-[20ch] text-balance font-display text-3xl font-semibold text-ink sm:text-4xl lg:text-5xl lg:leading-[1.1]">
            Trade Solana tokens with leverage, or launch a market for one.
          </h1>
          <div className="mt-5 grid gap-2 sm:flex">
            <ButtonLink href="/trade" kind="act" size="l" data-testid="landing-trade">{devnet ? "Start trading with test money" : "Start trading"}</ButtonLink>
            <ButtonLink href="/create" size="l" data-testid="landing-launch">Launch a market</ButtonLink>
          </div>
          {devnet ? (
            <p data-testid="landing-devnet-line" className="mt-3 max-w-[60ch] text-soft">
              Test USDC and SOL are free. Nothing here is real money. <Link href="/try" data-testid="landing-try-link" className="text-act hover:underline">How to try it</Link>
            </p>
          ) : null}
        </div>
        <Image src="/landing/char-markets.webp" unoptimized width={1626} height={369} priority alt="" aria-hidden="true" className="pointer-events-none -mb-6 h-auto w-full max-lg:hidden" />
      </section>
      <div className="flex items-baseline justify-between gap-3 px-3">
        <h2 className="text-lead font-semibold text-ink">Live markets</h2>
        <Link href="/markets" data-testid="landing-all-markets" className="-my-2.5 py-2.5 text-act hover:underline">All markets</Link>
      </div>
      <LeanHomeMarkets />
    </div>
  );
}
