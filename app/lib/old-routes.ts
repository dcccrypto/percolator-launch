/**
 * Routes of the earlier app that pay or sign with a key of the server (test money, rents, keeper registration). The one app on the new programs has its own faucet, with a limit a day and an
 * hour (api/lean/faucet), and calls none of these. They still answered there, with a limit of ten a minute for each address only: new wallets without end cost the mint key an account's rent each.
 * So on this build they are not there. First line of each handler, not in middleware: a path has more than one spelling.
 */
import { NextResponse } from "next/server";
import { isLeanEngine } from "@/lib/engine/config";

export const goneHere = (): NextResponse | null => (isLeanEngine() ? NextResponse.json({ error: "not a route of this app" }, { status: 404, headers: { "Cache-Control": "no-store" } }) : null);
