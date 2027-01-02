/** The connected wallet in the header and the list that hangs from it: the same whichever provider stands behind it. */
import { ring } from "@/components/lean/kit/base";

export const WALLET_BOX = `fig inline-flex h-8 max-w-[10rem] cursor-pointer items-center gap-2 truncate rounded-panel border border-line px-2.5 text-[12.5px] text-ink transition-colors duration-[120ms] hover:border-line-strong max-md:h-9 ${ring}`;
export const WALLET_MENU = "k-pop absolute right-0 top-full z-50 mt-1 w-[230px] rounded-panel border border-line-strong bg-panel p-1";
