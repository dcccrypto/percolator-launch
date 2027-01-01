import { redirect } from "next/navigation";
import { isValidReferralCodeShape } from "@/lib/waitlist/referralCode";

/**
 * Share-link landing: /r/<CODE>
 *
 * People on the list shared links of this shape. The link opens the front page and
 * brings the code along, so that whoever leaves an email there counts for the
 * person who sent them. Nobody needs a code.
 */
export default async function ReferralLandingPage({ params }: { params: Promise<{ code: string }> }) {
  const code = (await params).code.trim().toUpperCase();
  redirect(isValidReferralCodeShape(code) ? `/?referrer=${code}` : "/");
}
