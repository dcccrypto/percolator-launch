/** The words of the one fee split. A market that was launched while creators could choose keeps what the program wrote into it for good, and its pages go on saying so */
import type { FeeSplit, FeesTo } from "@/lib/engine/addons/launcher/earnings";

const pct = (bps: bigint) => `${Number(bps) / 100}%`;
/** true of every loss buffer, and what somebody whose fees go to one must know */
export const BUFFER_SHARED = "Everyone with money in the loss buffer shares it by the size of their part, and losses of traders are paid from it first. Once the market has ended, this money goes to the protocol instead.";
/** the finished page: one line under the trading fee */
export const feesToLine = (to: FeesTo | undefined, split: FeeSplit): string =>
  to === "buffer" ? `${pct(split.bufferBps)} of it goes to the loss buffer, none to you` : `${pct(10_000n - split.protocolBps - split.bufferBps)} of it is yours, see My markets`;
