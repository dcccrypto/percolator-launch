"use client";

/** /my-markets, /earn, /earn/<market> and /stake on the Lean engine: a person's markets are a part of the portfolio, so these addresses lead there. */
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { ButtonLink } from "@/components/ui/Button";
import { NextStep } from "../kit";
import { PageShell } from "../ui";

export const MY_MARKETS = "/portfolio#markets";
export default function LeanToMyMarkets() {
  const router = useRouter();
  useEffect(() => { router.replace(MY_MARKETS); }, [router]);
  return (
    <PageShell testid="lean-moved-page" title="My markets">
      <NextStep testid="lean-moved" action={<ButtonLink href={MY_MARKETS} size="sm" data-testid="lean-moved-link">Open</ButtonLink>}>Your markets are on your portfolio.</NextStep>
    </PageShell>
  );
}
