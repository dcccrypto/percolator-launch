import { buttonCls } from "@/components/lean/kit/button";

/**
 * What the server renders where a wallet-adapter ConnectButton will be (ConnectButtonAdapterGate,
 * and the header's lazily-loaded button): the disconnected button's box, invisible, so the real
 * button appears in place on hydration with no layout shift.
 *
 * Invisible rather than a visible "Connect wallet": a remembered wallet connects by itself and the
 * button then shows an address, so any visible guess would visibly change on hydration for someone.
 */
export function ConnectButtonPlaceholder() {
  return (
    <button data-k="wallet" type="button" tabIndex={-1} aria-hidden="true" data-state="placeholder" className={`invisible ${buttonCls("act")}`}>
      Connect wallet
    </button>
  );
}
