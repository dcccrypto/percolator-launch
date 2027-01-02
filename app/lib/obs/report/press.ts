/** A transaction that did not go through: at which stage, with which program error, under which signature. Said once per failure; never throws. */
import { notePress, obsOn } from "./client";

const SIG = /\b[1-9A-HJ-NP-Za-km-z]{86,88}\b/;
const DECLINED = /user rejected|rejected the request|user declined|declined the request|cancell?ed by (?:the )?user|user cancell?ed/i;

/** the stages at which nothing has gone out: an id there would name a signed transaction that was never sent, so none is kept */
const UNSENT = new Set(["wallet", "simulate", "before-send"]);

/** total: the flows call this from their catch, so no error value may make it throw (null then: nothing recorded) */
export function txFailure(e: unknown): TxFailure | null {
  try { return readFailure(e); } catch { return null; }
}
type TxFailure = { stage: string; code: string | null; sig?: string; msg: string };

function readFailure(e: unknown): TxFailure | null {
  const o = e as { name?: string; message?: string; code?: unknown; signature?: unknown; logs?: unknown; cause?: { message?: string } } | null;
  const msg = typeof o?.message === "string" ? o.message : String(e);
  // a flow that was stopped because the page was left: nobody saw anything go wrong
  if (o?.name === "TxCancelledError") return null;
  const text = [msg, Array.isArray(o?.logs) ? o.logs.join("\n") : "", o?.cause?.message ?? ""].join("\n");
  const hex = /custom program error: 0x([0-9a-f]+)/i.exec(text), num = /"Custom"\s*:\s*(\d+)|\bCustom\((\d+)\)/.exec(text);
  const code = hex ? String(parseInt(hex[1]!, 16)) : num ? (num[1] ?? num[2]!) : null;
  const declined = o?.code === 4001 || DECLINED.test(text);
  const stage = o?.name === "SimulationRefusal" ? "simulate" : declined ? "wallet" : /confirmation timeout/i.test(msg) ? "confirm"
    : /failed on.?chain/i.test(msg) ? "chain" : /nothing (?:more )?was sent/i.test(msg) ? "before-send" : "send";
  const sig = UNSENT.has(stage) ? undefined : typeof o?.signature === "string" ? o.signature : (stage === "confirm" || stage === "chain" ? SIG.exec(msg)?.[0] : undefined);
  return { stage, code: declined ? "declined" : code, ...(sig ? { sig } : {}), msg };
}

export function noteTxFailure(e: unknown, action = "transaction"): void {
  try {
    if (!obsOn()) return;
    const f = txFailure(e);
    if (f) notePress({ action, ...f, level: f.stage === "wallet" || f.stage === "simulate" ? "warn" : "error" });
  } catch { /* never */ }
}
