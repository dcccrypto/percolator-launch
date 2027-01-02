"use client";

/**
 * /portfolio until the page's own code is there: the server's HTML. It holds both sentences and the style shows one (app/globals.css): the <head> script marks a browser that remembers no wallet
 * (lib/engine/snapshot.ts NO_WALLET_ATTR), and only there is the page's own "Connect a wallet" said at once. A remembered wallet connects by itself, so there the page is still loading.
 * The other sentence is hidden in the HTML itself, so that a stylesheet that is not here says nothing of it. With a wallet connected or connecting, as on a later change of page, nobody is told to connect, whatever the mark from the start says. It is in every page's first code: nothing of the engine.
 */
import type { FC } from "react";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { ConnectButtonPlaceholder } from "@/components/wallet/ConnectButtonPlaceholder";
import { Page } from "../kit/card";
import { PageLoading } from "./PageLoading";

export const PortfolioFrame: FC = () => {
  const w = useWalletCompat(), here = !!w.publicKey || w.connecting;
  return (
    <>
      {here ? null : (
        <div className="k-visitor" style={{ display: "none" }}>
          {/* the box of ui.tsx's ConnectPrompt, so that nothing moves when the page takes its place. Its own test id: the page's own means that it has arrived */}
          <Page testid="lean-portfolio-frame" title="Portfolio" width="full">
            <div className="flex flex-col items-center gap-3 rounded-panel bg-panel px-6 py-10 text-center">
              <p className="text-soft">Connect a wallet to see your portfolio.</p>
              <ConnectButtonPlaceholder />
            </div>
          </Page>
        </div>
      )}
      <div className={here ? undefined : "k-known"}><PageLoading what="Your portfolio is loading." /></div>
    </>
  );
};
