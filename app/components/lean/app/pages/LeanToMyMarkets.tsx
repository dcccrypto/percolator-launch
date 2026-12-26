"use client";

/** /earn, /earn/<market> and /stake on the Lean engine: not offered, so these send people to My markets. */
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { ButtonLink } from "@/components/ui/Button";
import { PageShell, Panel } from "../ui";

export default function LeanToMyMarkets() {
  const router = useRouter();
  useEffect(() => { router.replace("/my-markets"); }, [router]);
  return (
    <PageShell testid="lean-moved-page" eyebrow="MARKETS" title="My markets" subtitle="This page has moved.">
      <Panel testid="lean-moved" title="Moved">
        <ButtonLink href="/my-markets" size="sm" data-testid="lean-moved-link">Go to My markets</ButtonLink>
      </Panel>
    </PageShell>
  );
}
