"use client";

/** Position NFTs: DEFERRED. The v3 custody client this panel drove is gone; v7.4 changes the sale transaction (payment before the transfer, buyer's NFT account, guarded snapshot) and has no UI here yet. */
import type { FC } from "react";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { DeferredPanel } from "./DeferredPanel";

export const PositionNftPanel: FC<{ ctx: AddonsContext }> = () => (
  <DeferredPanel addon="custody" title="Position NFTs" why="Minting, selling and closing a position NFT changed with the current custody program; nothing is sent from here." />
);
