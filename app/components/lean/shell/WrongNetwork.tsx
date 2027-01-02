"use client";
/** Before anybody signs: a wallet that is not for this network reads which one it is on; one that may stand on Mainnet (it does not say: lib/wallet-chains.ts) reads what to look at, once. */
import { useEffect, useState, type FC } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletAdapterAvailable } from "@/hooks/useWalletAdapterAvailable";
import { getNetwork } from "@/lib/config";
import { MAY_BE_ON_MAINNET, chainsOf, hasReadNetwork, mayBeOnMainnet, setReadNetwork, wrongNetwork } from "@/lib/wallet-chains";
import { ring } from "../kit";
import Link from "next/link";
import { Strip } from "./Strip";

const Said: FC = () => {
  const { wallet, publicKey } = useWallet(), net = getNetwork(), me = publicKey?.toBase58(), chains = me ? chainsOf(wallet?.adapter, me) : null, wrong = wrongNetwork(chains, net), [put, setPut] = useState<string | null>(null);
  if (wrong) return <Strip testid="wrong-network">{wrong}</Strip>;
  if (!me || !mayBeOnMainnet(chains, net) || put === me || hasReadNetwork(me)) return null;
  const press = `relative ml-3 cursor-pointer whitespace-nowrap rounded-[2px] font-semibold underline before:absolute before:-inset-x-1.5 before:-inset-y-2 before:content-[''] ${ring}`;
  return <Strip testid="wallet-network">{MAY_BE_ON_MAINNET}<Link href="/try" className={press}>How</Link><button type="button" data-k="notice" data-testid="wallet-network-ok" onClick={() => { setReadNetwork(me); setPut(me); }} className={press}>It is on Devnet</button></Strip>;
};
/** in the browser only: the server has no wallet to ask */
export const WrongNetwork: FC = () => {
  const [here, setHere] = useState(false), can = useWalletAdapterAvailable();
  useEffect(() => setHere(true), []);
  return here && can ? <Said /> : null;
};
