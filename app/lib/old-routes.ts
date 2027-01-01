/**
 * Routes of the earlier devnet app. percolator.trade and mainnet.percolatorlaunch.com are both built from this branch; the devnet app is at devnet.percolator.trade.
 * First line of each handler, not in middleware: a path has more than one spelling. The handlers stay for the way back and for their tests (__tests__/setup.ts).
 */
import { NextResponse } from "next/server";

const gone = () =>
  NextResponse.json(
    { error: "Not offered here. Devnet is at devnet.percolator.trade." },
    { status: 404, headers: { "Cache-Control": "no-store" } },
  );

/** Test money: not on any build of this branch. */
export const goneHere = (): NextResponse | null => gone();

/** Market registration and keeper enrolment: the mainnet app keeps them. */
export const goneOnDevnet = (): NextResponse | null =>
  process.env.NEXT_PUBLIC_DEFAULT_NETWORK?.trim() === "devnet" ? gone() : null;
