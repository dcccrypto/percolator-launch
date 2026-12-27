"use client";

/** /earn and /earn/<market> on the Lean engine: what earns is a stake in an insurance fund, so these addresses lead to /stake. */
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { ButtonLink, NextStep } from "../../kit";
import { PageShell } from "../ui";

export default function LeanToStake() {
  const router = useRouter();
  useEffect(() => { router.replace("/stake"); }, [router]);
  return (
    <PageShell testid="lean-moved-page" title="Stake">
      <NextStep testid="lean-moved" action={<ButtonLink href="/stake" size="s"><span data-testid="lean-moved-link">Open</span></ButtonLink>}>Staking is on the Stake page.</NextStep>
    </PageShell>
  );
}
