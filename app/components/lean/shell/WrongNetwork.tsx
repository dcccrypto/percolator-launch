"use client";
/** A wallet that says itself that its account is not for this network. Most wallets offer every network, or say nothing: then nothing is said here either. */
import { useEffect, useState, type FC } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletAdapterAvailable } from "@/hooks/useWalletAdapterAvailable";
import { getNetwork } from "@/lib/config";
import { Strip } from "./Strip";

/** the networks the account in use is for, as the wallet lists them ("solana:mainnet"); null: it lists none */
export function chainsOf(adapter: unknown, address: string | undefined): readonly string[] | null {
  const w = (adapter as { wallet?: { accounts?: readonly { address?: string; chains?: readonly string[] }[] } } | null | undefined)?.wallet;
  const chains = w?.accounts?.find((a) => a.address === address)?.chains?.filter((c) => c.startsWith("solana:"));
  return chains?.length ? chains : null;
}
const Said: FC = () => {
  const { wallet, publicKey } = useWallet(), net = getNetwork(), chains = publicKey ? chainsOf(wallet?.adapter, publicKey.toBase58()) : null;
  if (!chains || chains.includes(`solana:${net}`)) return null;
  return <Strip testid="wrong-network">Your wallet is set to another network. Switch it to {net === "devnet" ? "Devnet" : "Mainnet"} in the wallet&apos;s settings, then connect again.</Strip>;
};
/** in the browser only: the server has no wallet to ask */
export const WrongNetwork: FC = () => {
  const [here, setHere] = useState(false), can = useWalletAdapterAvailable();
  useEffect(() => setHere(true), []);
  return here && can ? <Said /> : null;
};
