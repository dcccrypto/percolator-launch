"use client";

import { Buffer } from "buffer";
if (typeof globalThis.Buffer === "undefined") {
  globalThis.Buffer = Buffer;
}

import { FC, ReactNode } from "react";
import { WalletProvider } from "@/components/providers/WalletProvider";
import { ToastProvider } from "@/hooks/useToast";
import dynamic from "next/dynamic";
import { ObsSelftest } from "@/components/obs/ObsSelftest";
import { Toaster } from "@/components/lean/kit/toast";
import { OneToast } from "@/components/lean/shell/OneToast";
import { LeftPress } from "@/components/lean/app/terminal/LeftPress";
import { explorerTx } from "@/components/lean/app/words";
import { isLeanEngine } from "@/lib/engine/config";

// Lean build only: one engine adapter + add-on context shared by every page (components/lean/app). The rust build never loads the chunk.
const LeanAppProvider = dynamic(() => import("@/components/lean/app/LeanAppProvider").then((m) => m.LeanAppProvider));
const LEAN = isLeanEngine();
// The list of pages asks for the open page's code as soon as it runs (components/lean/app/pages.tsx). Everything under WalletProvider waits for the wallet library's file, the frame among it:
// asked for here, the page's code comes beside that file and not after it.
if (LEAN && typeof window !== "undefined") import("@/components/lean/app/pages").catch(() => {});

// The older engine only (Lean renders its own toasts and has no lot exponents): neither the toast animation nor the SDK behind the loader is in a Lean first load.
const ToastContainer = dynamic(() => import("@/components/ui/Toast").then((m) => m.ToastContainer));
const LotExpLoaderBridge = dynamic(() => import("@/components/v22/LotExpLoaderBridge").then((m) => m.LotExpLoaderBridge));
const SlotSecondsLearner = dynamic(() => import("@/components/v22/SlotSecondsLearner").then((m) => m.SlotSecondsLearner));

// Renders nothing; resumes this device's unfinished market registrations once the page has
// loaded. Loaded after hydration so the keeper-registration client (and the SDK under it)
// is not in every page's first-load bundle.
const ResumeKeeperRegistrations = dynamic(
  () => import("@/components/create/ResumeKeeperRegistrations").then((m) => m.ResumeKeeperRegistrations),
  { ssr: false },
);

export const Providers: FC<{ children: ReactNode }> = ({ children }) => {
  return (
    <WalletProvider>
      <ToastProvider>
        {LEAN ? <LeanAppProvider>{children}</LeanAppProvider> : children}
        {LEAN ? <><OneToast /><LeftPress /><Toaster link={explorerTx} /></> : <ToastContainer />}
        {LEAN ? null : <ResumeKeeperRegistrations />}
        {LEAN ? null : <LotExpLoaderBridge />}
        {LEAN ? null : <SlotSecondsLearner />}
        <ObsSelftest />
      </ToastProvider>
    </WalletProvider>
  );
};
