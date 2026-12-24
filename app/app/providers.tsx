"use client";

import { Buffer } from "buffer";
if (typeof globalThis.Buffer === "undefined") {
  globalThis.Buffer = Buffer;
}

import { FC, ReactNode } from "react";
import { WalletProvider } from "@/components/providers/WalletProvider";
import { ToastProvider } from "@/hooks/useToast";
import { ToastContainer } from "@/components/ui/Toast";
import dynamic from "next/dynamic";
import { ObsSelftest } from "@/components/obs/ObsSelftest";
import { isLeanEngine } from "@/lib/engine/config";

// Lean build only: one engine adapter + add-on context shared by every page (components/lean/app). The rust build never loads the chunk.
const LeanAppProvider = dynamic(() => import("@/components/lean/app/LeanAppProvider").then((m) => m.LeanAppProvider));
const LEAN = isLeanEngine();

// Rust build only: in a chunk of its own, because statically imported it put the v2.2 SDK into every Lean page's first load.
const LotExpLoaderBridge = dynamic(() => import("@/components/v22/LotExpLoaderBridge").then((m) => m.LotExpLoaderBridge));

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
        <ToastContainer />
        {LEAN ? null : <ResumeKeeperRegistrations />}
        {LEAN ? null : <LotExpLoaderBridge />}
        <ObsSelftest />
      </ToastProvider>
    </WalletProvider>
  );
};
