"use client";

/** /wallet on the Lean engine: the wallet is a part of the portfolio, so this address leads there. */
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { ButtonLink, NextStep, Page } from "../../kit";

export const WALLET = "/portfolio#wallet";
export default function LeanToWallet() {
  const router = useRouter();
  useEffect(() => { router.replace(WALLET); }, [router]);
  return (
    <Page testid="lean-moved-page" title="Wallet" width="text">
      <NextStep testid="lean-moved" action={<ButtonLink href={WALLET} size="s" data-testid="lean-moved-link">Open</ButtonLink>}>Your wallet is on your portfolio.</NextStep>
    </Page>
  );
}
