import { redirect } from "next/navigation";

/**
 * Share-link landing: /r/<CODE>
 *
 * People on the list shared links of this shape. Devnet is open to everyone now,
 * so a code is not needed and the link opens the front page.
 */
export default function ReferralLandingPage() {
  redirect("/");
}
