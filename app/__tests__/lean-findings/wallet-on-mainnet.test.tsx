// @vitest-environment happy-dom
/**
 * A wallet that stands on Mainnet and comes to this devnet site. The wallet below is a Wallet Standard wallet as Phantom and Backpack register one: its account is for every network, it
 * says nowhere which one it stands on, and it previews what it is asked to sign on the network it is TOLD, else on its own. Everything between it and the page is the real code: the real
 * @solana/wallet-adapter-react, the real standard adapter, our bridge and our notice.
 */
import React, { useContext, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { Keypair, Transaction, TransactionInstruction } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@solana/wallet-adapter-wallets", () => ({ SolflareWalletAdapter: class { name = "Solflare"; url = ""; icon = ""; readyState = "Loadable"; publicKey = null; connected = false; connecting = false; on() { return this; } off() { return this; } } })); // its package does not load outside a bundler; its network is lib/v22/devnet-only-nb2.test.ts
import WalletAdapterProviderClient from "@/components/providers/WalletAdapterProviderClient";
import { WrongNetwork } from "@/components/lean/shell/WrongNetwork";
import { WalletAdapterAvailableContext } from "@/hooks/useWalletAdapterAvailable";
import { WalletApiContext, type WalletApi } from "@/hooks/walletApiContext";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { whyNot } from "@/lib/engine/addons/seat/words";
import { isDevnetV22Enabled } from "@/lib/v22/flag";

const SIGN = "solana:signTransaction", EVERY = ["solana:mainnet", "solana:devnet", "solana:testnet", "solana:localnet"];
interface Asked { told: string | undefined; previewedOn: string; blockhash: string; programs: string[]; screen: string }
/** where our programs are: on devnet alone */
const OURS = Keypair.generate().publicKey;

class PhantomLike {
  version = "1.0.0" as const; icon = "data:image/svg+xml;base64,PHN2Zy8+" as const;
  asked: Asked[] = []; requests = 0; says: "sign" | { code: number; message: string } = "sign";
  #account: { address: string; publicKey: Uint8Array; chains: readonly string[]; features: readonly string[] } | null = null;
  constructor(readonly name: string, readonly kp: Keypair, readonly standsOn: string, readonly chains: readonly string[] = EVERY) {}
  /** what it lists in place of the account in use, without a word to the page */ lists: "it" | "another" | "none" = "it";
  get accounts() { return !this.#account || this.lists === "none" ? [] : this.lists === "another" ? [{ ...this.#account, address: OURS.toBase58(), publicKey: OURS.toBytes() }] : [this.#account]; }
  get features() {
    return {
      "standard:connect": { version: "1.0.0", connect: async () => { this.#account ??= { address: this.kp.publicKey.toBase58(), publicKey: this.kp.publicKey.toBytes(), chains: this.chains, features: [SIGN] }; return { accounts: this.accounts }; } },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => { this.#account = null; } },
      "standard:events": { version: "1.0.0", on: () => () => {} },
      [SIGN]: { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: this.#sign },
    };
  }
  /** the checks of the standard's own reference wallet (anza-xyz/wallet-standard, packages/wallets/ghost) */
  #sign = async (...inputs: { account: unknown; transaction: Uint8Array; chain?: string }[]) => {
    this.requests++;
    if (new Set(inputs.map((i) => i.chain).filter(Boolean)).size > 1) throw new Error("conflicting chain");
    const out = inputs.map((i) => {
      if (i.account !== this.#account) throw new Error("invalid account");
      if (i.chain && !EVERY.includes(i.chain)) throw new Error("invalid chain");
      const t = Transaction.from(i.transaction), programs = t.instructions.map((x) => x.programId.toBase58()), on = i.chain ?? this.standsOn;
      const known = on === "solana:devnet" || !programs.includes(OURS.toBase58());
      this.asked.push({ told: i.chain, previewedOn: on, blockhash: t.recentBlockhash!, programs, screen: known ? "a preview of the order" : "could not be simulated, this site could be malicious" });
      return t;
    });
    if (this.says !== "sign") throw this.says; // a plain object, as a wallet's provider rejects
    return out.map((t) => { t.partialSign(this.kp); return { signedTransaction: new Uint8Array(t.serialize()) }; });
  };
}
const register = (w: PhantomLike) => act(async () => { window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api: { register(x: unknown): void }) => api.register(w) })); });

let api!: WalletApi, endpoint = "", names: string[] = [], select!: (n: string) => void, adapter: unknown;
const Probe = () => {
  api = useContext(WalletApiContext) as WalletApi; const w = useWallet(); endpoint = useConnection().connection.rpcEndpoint;
  names = w.wallets.map((x) => x.adapter.name); select = (n) => w.select(n as Parameters<typeof w.select>[0]); adapter = w.wallet?.adapter; return null;
};
const Site = () => { const [on] = useState(true); return <WalletAdapterAvailableContext.Provider value={on}><WalletAdapterProviderClient><WrongNetwork /><Probe /></WalletAdapterProviderClient></WalletAdapterAvailableContext.Provider>; };
let n = 0;
async function connected(standsOn: string, chains?: readonly string[]) {
  const w = new PhantomLike(`Phantom ${++n}`, Keypair.generate(), standsOn, chains);
  const view = render(<Site />); await register(w);
  await waitFor(() => expect(names).toContain(w.name));
  await act(async () => { select(w.name); }); await waitFor(() => expect(api.publicKey?.toBase58()).toBe(w.kp.publicKey.toBase58()));
  return { w, view };
}
const BLOCKHASH = Keypair.generate().publicKey.toBase58();
const ours = (w: PhantomLike) => { const t = new Transaction().add(new TransactionInstruction({ programId: OURS, keys: [{ pubkey: w.kp.publicKey, isSigner: true, isWritable: true }], data: Buffer.from([1]) })); t.recentBlockhash = BLOCKHASH; t.feePayer = w.kp.publicKey; return t; };

beforeEach(() => { localStorage.clear(); vi.spyOn(console, "error").mockImplementation(() => {}); vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network"); })); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("a wallet that stands on Mainnet, on the build the site runs (no v2.2 flag)", () => {
  it("the flag is off here, as on the site", () => { expect(isDevnetV22Enabled()).toBe(false); });

  it("is asked for solana:devnet, for one transaction, for several, and for one the bridge sends itself", async () => {
    const { w } = await connected("solana:mainnet");
    await act(async () => { await api.signTransaction!(ours(w)); });
    await act(async () => { await api.signAllTransactions!([ours(w), ours(w)]); });
    await act(async () => { await api.signAndSendTransaction!(ours(w)).catch(() => {}); });
    expect(w.asked.map((a) => a.told)).toEqual(Array(4).fill("solana:devnet"));
    expect(new Set(w.asked.map((a) => a.screen))).toEqual(new Set(["a preview of the order"]));
    expect(w.requests).toBe(3); // several are one window
  });

  it("gets the transaction as it was built: our program, the devnet blockhash, and what comes back is signed by it", async () => {
    const { w } = await connected("solana:mainnet"), t = ours(w); let back!: Transaction;
    await act(async () => { back = await api.signTransaction!(t); });
    expect(w.asked).toEqual([expect.objectContaining({ blockhash: BLOCKHASH, programs: [OURS.toBase58()] })]);
    expect(back.verifySignatures()).toBe(true); expect(back.serializeMessage().equals(t.serializeMessage())).toBe(true);
  });

  it("a person who says no is heard as before: the adapter's own error around the wallet's", async () => {
    const { w } = await connected("solana:mainnet"); w.says = { code: 4001, message: "User rejected the request." };
    const e = await api.signTransaction!(ours(w)).then(() => null, (x: unknown) => x) as Error & { error?: unknown };
    expect(e).toBeInstanceOf(Error); expect(e.name).toBe("WalletSignTransactionError"); expect(e.message).toBe("User rejected the request."); expect(e.error).toBe(w.says);
  });

  it("reads on the page, before it signs, that the site is on Devnet and what to do when the wallet is on Mainnet; once read it can be put away for this wallet", async () => {
    const { w, view } = await connected("solana:mainnet");
    const said = screen.getByTestId("wallet-network").textContent!;
    expect(said).toMatch(/This site runs on Devnet, with test money\./); expect(said).toMatch(/If your wallet is on Mainnet, switch it to Devnet before you sign\./);
    expect(screen.getByTestId("wallet-network").querySelector("a")!.getAttribute("href")).toBe("/try");
    expect(w.requests).toBe(0);
    fireEvent.click(screen.getByTestId("wallet-network-ok")); expect(screen.queryByTestId("wallet-network")).toBeNull();
    view.unmount(); render(<Site />); await waitFor(() => expect(api.publicKey?.toBase58()).toBe(w.kp.publicKey.toBase58())); expect(screen.queryByTestId("wallet-network")).toBeNull();
    cleanup(); localStorage.removeItem("walletName"); await connected("solana:mainnet"); expect(screen.getByTestId("wallet-network")).toBeTruthy(); // another wallet has not read it
  });
});

describe("a browser that keeps nothing", () => {
  it("the line can be put away there too, for as long as the page is open", async () => {
    await connected("solana:mainnet"); const set = vi.fn(() => { throw new Error("no store"); }); vi.stubGlobal("localStorage", { getItem: () => null, setItem: set, removeItem: () => {}, clear: () => {} });
    fireEvent.click(screen.getByTestId("wallet-network-ok")); expect(set).toHaveBeenCalled(); expect(screen.queryByTestId("wallet-network")).toBeNull();
  });
});

describe("a wallet whose account is for Mainnet alone", () => {
  it("reads that it is on Mainnet, and is not asked to sign at all", async () => {
    const { w } = await connected("solana:mainnet", ["solana:mainnet"]);
    expect(screen.getByTestId("wrong-network").textContent).toBe("Your wallet is on Mainnet. This site runs on Devnet, with test money. Switch the wallet to Devnet in its settings and connect again, or use another wallet with the same account."); expect(screen.queryByTestId("wallet-network")).toBeNull();
    for (const ask of [() => api.signTransaction!(ours(w)), () => api.signAllTransactions!([ours(w)]), () => api.signAndSendTransaction!(ours(w))]) {
      await expect(ask()).rejects.toThrow(/Your wallet is on Mainnet\..*Nothing was signed\./);
      // and the order box and the launch page say it in the same words
      const e = await ask().then(() => null, (x: unknown) => x);
      expect(whyNot(e)).toMatch(/^Your wallet is on Mainnet\..*Nothing was signed\.$/); expect(friendlyRpcError(e)).toBe(whyNot(e));
    }
    expect(w.requests).toBe(0);
  });
  it.each(["another", "none"] as const)("one that lists %s in place of the page's account is not asked: it could only be asked without the network", async (lists) => {
    for (const chains of [["solana:mainnet"], EVERY]) {
      const { w } = await connected("solana:mainnet", chains); w.lists = lists;
      for (const ask of [() => api.signTransaction!(ours(w)), () => api.signAllTransactions!([ours(w)]), () => api.signAndSendTransaction!(ours(w))]) { const e = await ask().then(() => null, (x: unknown) => x); expect(whyNot(e)).toBe("Your wallet does not list the account you connected with any more. Connect it again. Nothing was signed."); }
      expect(w.requests).toBe(0); w.lists = "it"; cleanup(); localStorage.clear();
    }
  });
  it("one that lists no networks is asked as before", async () => {
    const { w } = await connected("solana:mainnet", []); await act(async () => { await api.signTransaction!(ours(w)); }); expect(w.asked.map((a) => a.told)).toEqual([undefined]);
  });
  it("one that is on devnet alone reads nothing", async () => {
    await connected("solana:devnet", ["solana:devnet"]);
    expect(screen.queryByTestId("wrong-network")).toBeNull(); expect(screen.queryByTestId("wallet-network")).toBeNull();
  });
});

describe("Android's own wallet link", () => {
  it("is told devnet, whatever the site's address is", async () => {
    const { default: guess } = await import("../../node_modules/@solana/wallet-adapter-react/lib/esm/getInferredClusterFromEndpoint.js" as string) as { default: (e?: string) => string };
    render(<Site />); expect(window.location.host).not.toMatch(/devnet/); expect(guess(endpoint)).toBe("devnet"); expect(new URL(endpoint).pathname).toBe("/api/rpc");
  });
});
