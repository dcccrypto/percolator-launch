"use client";

/** /stake on the Lean engine: buffer staking lives on /earn, so this sends people there. */
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { ButtonLink } from "@/components/ui/Button";
import { PageShell, Panel } from "../ui";

export default function LeanStake() {
  const router = useRouter();
  useEffect(() => { router.replace("/earn"); }, [router]);
  return (
    <PageShell testid="lean-stake-page" eyebrow="STAKE" title="Stake" subtitle="Staking is now on Earn.">
      <Panel testid="lean-stake-moved" title="Moved">
        <ButtonLink href="/earn" size="sm" data-testid="lean-stake-earn-link">Go to Earn</ButtonLink>
      </Panel>
    </PageShell>
  );
}
