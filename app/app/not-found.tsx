import type { Metadata } from "next";
import { Fault } from "@/components/lean/shell/Fault";
import { ButtonLink } from "@/components/lean/kit";

export const metadata: Metadata = { title: "Page not found", robots: { index: false } };

export default function NotFound() {
  return (
    <Fault title="There is no page here" actions={<><ButtonLink kind="act" href="/markets">All markets</ButtonLink><ButtonLink href="/">Start page</ButtonLink></>}>
      <p>The address may be mistyped, or the page has moved.</p>
    </Fault>
  );
}
