"use client";

/** Earn tranches: DEFERRED. The v1 client this panel drove is gone; EarnTranche v6e (768 B cfg, escrowed batched exits, 5 new ops) has no UI here yet. */
import type { FC } from "react";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { DeferredPanel } from "./DeferredPanel";

export const EarnTranchePanel: FC<{ ctx: AddonsContext }> = () => (
  <DeferredPanel addon="earn" title="Earn tranches" why="The deposit and withdrawal flow of the first Earn version cannot run against the current program (batched exits); nothing is sent from here." />
);
