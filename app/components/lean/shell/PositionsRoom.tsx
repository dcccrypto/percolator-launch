"use client";
/** The line under the header with the open positions, on every page but the trade page, which shows them itself. Without any it has no height. */
import { useEffect, type FC } from "react";
import dynamic from "next/dynamic";
import { useLeanAccount } from "../app/LeanAppProvider";
import { setHeld } from "./held";

/** its own chunk, as the owner's notices: the header does not wait for it. It reads nothing that they do not read already */
const PositionsBar = dynamic(() => import("../app/PositionsBar"), { ssr: false });
/** a wallet that comes back by itself is there by then */
export const WALLET_MS = 5_000;

export const PositionsRoom: FC = () => {
  const wallet = useLeanAccount().wallet, me = wallet?.toBase58?.() ?? "";
  useEffect(() => { if (me) return; const t = setTimeout(() => setHeld(false), WALLET_MS); return () => clearTimeout(t); }, [me]);
  return <div data-testid="positions-room" className="k-positions sticky top-12 z-40 shrink-0 bg-panel">{me ? <PositionsBar key={me} /> : null}</div>;
};
