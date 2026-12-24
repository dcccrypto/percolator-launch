/**
 * The Earn program's own accept / refuse rules on the in-memory chain (EarnTranche v10, companions/earn-tranche EarnTranche.lean: handleCompleteExit, directExit, handleClaimSettled, handleSweep,
 * handleMaterialize, handleCancelExit, CloseBatch / checkPvState, creditCash), so that a flow which the real program would refuse fails in the tests too. Money moves between the fake token accounts.
 */
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { companions } from "@percolator/lean";
import { ata, Chain, earnWorld, k, ticketAcct, tokenAcct, u64, type EarnOpts } from "./m5c-chain";

type Ix = { programId: PublicKey; data: Buffer; keys: { pubkey: PublicKey; isSigner: boolean }[] };
export const refusal = (program: PublicKey, code: number) =>
  Object.assign(new Error("Simulation failed"), { logs: [`Program ${program.toBase58()} failed: custom program error: 0x${code.toString(16)}`] });
/** cfg offsets (EarnTranche.lean CfgOff) */
export const C = { exitWindow: 416, tktPv: 432, delay: 312, batchActive: 384, batchUnlock: 400, batchEligible: 408, grpSeqS: 528, grpSeqJ: 536, grpS: 544, grpJ: 568, launchedOpen: 592, recExp: 600, pvQueued: 608, exitCapExp: 616, extActive: 624, extOpen: 632, extSharesRem: 640, extCashRem: 656, extCap: 664, extSlot: 672, jSkipSeq: 680, cashTok: 688, grpJFill: 728 } as const;

export function cloneChain(c: Chain): Chain {
  const n = new Chain(); n.slot = c.slot; n.height = c.height;
  for (const [k, v] of c.accts) n.accts.set(k, { owner: v.owner, data: Buffer.from(v.data) });
  return n;
}

/** Runs the instructions in order. All or nothing, like a transaction. */
export function earnExec(chain: Chain, program: PublicKey, ixs: Ix[]): void {
  const run = cloneChain(chain);
  for (const ix of ixs) step(run, program, ix);
  chain.accts.clear(); for (const [k, v] of run.accts) chain.accts.set(k, v);
}

function step(chain: Chain, program: PublicKey, ix: Ix) {
  const key = (i: number) => ix.keys[i].pubkey, acct = (i: number) => chain.accts.get(key(i).toBase58());
  const need = (ok: boolean, code: number) => { if (!ok) throw refusal(program, code); };
  const u = (b: Buffer, at: number) => b.readBigUInt64LE(at);
  if (ix.programId.equals(SystemProgram.programId)) { if (acct(1)) throw refusal(ix.programId, 0); chain.put(key(1), TOKEN_PROGRAM_ID, Buffer.alloc(165)); return; } // createAccount
  if (ix.programId.equals(TOKEN_PROGRAM_ID) && ix.data[0] === 3) { // Transfer: the balance is looked at first, also when both accounts are the same
    const from = acct(0)?.data, n = u(ix.data, 1); if (!from || u(from, 64) < n) throw refusal(TOKEN_PROGRAM_ID, 1);
    from.writeBigUInt64LE(u(from, 64) - n, 64); const to = acct(1)!.data; to.writeBigUInt64LE(u(to, 64) + n, 64); return;
  }
  if (ix.programId.equals(TOKEN_PROGRAM_ID)) { if (ix.data[0] === 18) chain.put(key(0), TOKEN_PROGRAM_ID, tokenAcct(key(1), new PublicKey(ix.data.subarray(1, 33)), 0n)); return; } // InitializeAccount3
  if (!ix.programId.equals(program)) { // "create the token account if it is missing": refused when it is there and belongs to somebody else
    if (ix.data[0] === 1) { const a = acct(1); if (!a || a.owner.equals(SystemProgram.programId)) chain.put(key(1), TOKEN_PROGRAM_ID, tokenAcct(key(3), key(2), 0n)); else if (!key(2).equals(new PublicKey(a.data.subarray(32, 64)))) throw refusal(ix.programId, 0); }
    return;
  }
  const cfgKey = key(0), cfg = acct(0)!.data, g = (at: number) => u(cfg, at), set = (at: number, v: bigint) => u64(cfg, at, v);
  const settle = (receipt: Buffer): boolean => { // checkPvState
    if (g(C.extActive) !== 0n || g(C.pvQueued) === 0n || u(receipt, 88) !== 0n) return false;
    need(u(receipt, 72) === g(C.recExp) - g(C.pvQueued) && g(C.tktPv) === g(C.pvQueued), 1109);
    set(C.extActive, 1n); set(C.extOpen, g(C.launchedOpen)); set(C.extSharesRem, g(C.pvQueued)); set(C.extCashRem, 0n); set(C.extCap, g(C.exitCapExp)); set(C.extSlot, chain.slot);
    set(C.recExp, u(receipt, 72)); for (const at of [C.tktPv, C.pvQueued, C.exitCapExp, C.batchActive, C.batchEligible, C.launchedOpen]) set(at, 0n);
    return true;
  };
  const credit = (cash: Buffer) => { // creditCash
    const bal = u(cash, 64), cap = g(C.extCap), top = bal > cap ? cap : bal;
    if (top > g(C.extCashRem)) set(C.extCashRem, top);
    const short = g(C.extSlot) + g(C.delay) + g(C.exitWindow), rem = g(C.extCashRem);
    if (g(C.extActive) === 1n && (rem >= cap - cap / 10_000n || (chain.slot > short && chain.slot > g(C.extSlot) && chain.slot - g(C.extSlot) > 1_512_000n))) set(C.extActive, 2n);
  };
  const mat = (x: bigint, sh: bigint, rem: bigint) => (x === sh ? rem : (x * rem) / sh);
  const launched = (t: Buffer) => t[5] === 1 || u(t, 112) <= g(t[4] === 0 ? C.grpSeqS : C.grpSeqJ);
  const materialize = (t: Buffer) => {
    const at = t[4] === 0 ? C.grpS : C.grpJ, sh = g(at), x = u(t, 72), pv = mat(x, sh, g(at + 8));
    let kept = x;
    if (t[4] === 1) { kept = mat(x, sh, g(C.grpJFill)); set(C.grpJFill, g(C.grpJFill) - kept); }
    set(at, sh - x); set(at + 8, g(at + 8) - pv); t[5] = 1; u64(t, 72, kept); u64(t, 104, pv); u64(t, 120, x - kept);
  };
  const close = (i: number) => chain.accts.delete(key(i).toBase58());
  const pay = (from: Buffer | null, to: Buffer, x: bigint) => { if (from) u64(from, 64, u(from, 64) - x); u64(to, 64, u(to, 64) + x); };
  switch (ix.data[0]) {
    case 4: {
      const t = acct(1), signer = ix.keys[2].isSigner; need(!!t, 1011);
      const tk = t!.data, vault = acct(5)!.data, receipt = acct(6)!.data, dest = acct(8); need(!!dest, 1013);
      const pfl = [...chain.accts.values()].find((a) => a.data.length === 976)!.data, before = ix.data.length >= 17 ? u(ix.data, 9) : 0n;
      if (settle(receipt)) return;                                                           // success, and nothing was paid
      if (u(vault, 264) === 0n && process.env.NEXT_PUBLIC_LEAN_CORE_RULES === "portfolio-v1") { // directExit: one ticket by itself, in tranche shares
        need(g(C.extActive) === 0n, 1110); need(signer, 6); need(tk[5] === 0, 1101); need(chain.slot >= u(tk, 96) + g(C.delay), 1012);
        const b = u(tk, 72), max = ix.data.length >= 9 ? u(ix.data, 1) : 0n, x = max > 0n && max < b ? max : b, junior = tk[4] === 1;
        const [shOff, deadOff, pendOff, mintOff] = junior ? [328, 344, 504, 264] : [320, 336, 496, 232];
        const supply = u(chain.accts.get(new PublicKey(cfg.subarray(mintOff, mintOff + 32)).toBase58())!.data, 36), sh = supply + g(deadOff) + g(pendOff) + (junior ? g(736) : 0n);
        const R = u(receipt, 72), T = u(vault, 152), cap = u(pfl, 88) + u(pfl, 16), B = g(C.tktPv), nav = ((R - B) * cap) / T, hw = g(360);
        let claim = g(352);
        if (nav > hw && g(320) > g(336) && hw > 0n) claim += ((((nav - hw) * claim) / hw) * g(296)) / 10_000n;
        const vs = nav < claim ? nav : claim; need(x < sh, 1005);
        const value = (x * (junior ? nav - vs : vs)) / sh; need(cap > 0n && T > 0n, 1017);
        const q = (value * T) / cap; need(q < R, 1017);
        const due = (q * cap) / T; need(due > 0n || x === b, 1016); need(due >= before, 1009);
        if (due > 0n && chain.slot < u(receipt, 80) + u(vault, 136)) throw refusal(new PublicKey(cfg.subarray(104, 136)), 501); // the vault's lockup
        const claimPost = junior ? claim : claim - (x * claim) / sh, navPost = ((R - q - B) * (cap - due)) / (T - q);
        if (junior) need(navPost - (navPost < claimPost ? navPost : claimPost) >= (claimPost * g(304) + 9_999n) / 10_000n, 1007);
        need(g(pendOff) >= x, 1005);
        pay(null, dest!.data, due); u64(vault, 152, T - q); u64(pfl, 88, u(pfl, 88) - due); u64(receipt, 72, R - q); set(C.recExp, R - q);
        set(shOff, sh - x); set(pendOff, g(pendOff) - x); set(352, claimPost); u64(tk, 72, b - x);
        if (x === b) close(1);
        return;
      }
      need(g(C.extActive) === 0n, 1110); need(launched(tk), 1101);
      if (tk[5] === 0) materialize(tk);
      need(u(tk, 120) === 0n, 1111);
      const b = u(tk, 104); if (b === 0n) { close(1); return; }
      need(g(C.batchActive) === 1n, 1019); need(chain.slot >= g(C.batchUnlock), 1012);
      const max = ix.data.length >= 9 ? u(ix.data, 1) : 0n, x = max > 0n && max < b ? max : b, total = u(vault, 152), cap = u(pfl, 88) + u(pfl, 16);
      need(cap > 0n && total > x, 1003);
      const pend = u(receipt, 88), snap = u(vault, 264) > 0n; need(!snap || (pend > 0n && x <= pend), 1106);
      const live = (x * cap) / total, lim = snap ? (x * u(receipt, 120)) / pend : live, due = live < lim ? live : lim;
      need(signer || (snap && lim <= live), 6); /* strangerMayPay */ need(due > 0n || (lim === 0n && x === b), 1016); need(x === b || ((b - x) * cap) / total > 0n, 1016);
      need(due >= before, 1009);
      pay(null, dest!.data, due); u64(vault, 152, total - x); u64(pfl, 88, u(pfl, 88) - due); u64(tk, 104, b - x); set(C.tktPv, g(C.tktPv) - x);
      if (snap) { u64(receipt, 88, pend - x); u64(receipt, 120, u(receipt, 120) - due); u64(receipt, 72, u(receipt, 72) - x); if (g(C.pvQueued) > 0n) { set(C.pvQueued, g(C.pvQueued) - x); set(C.exitCapExp, g(C.exitCapExp) - due); set(C.recExp, g(C.recExp) - x); } }
      if (x === b) close(1);
      return;
    }
    case 5: {
      const t = [...ix.keys].map((_, i) => acct(i)).find((a) => a?.owner.equals(program) && a.data.length === 128)!.data;
      need(!launched(t), 1108); need(t[4] === 0 || u(t, 112) <= g(C.jSkipSeq), 1108); need(chain.slot > u(t, 96), 1108);
      close(ix.keys.findIndex((x) => chain.accts.get(x.pubkey.toBase58())?.data === t)); return;
    }
    case 7: { if (settle(acct(3)!.data)) return; need(g(C.batchActive) === 1n, 1019); need(g(C.batchEligible) === 0n || chain.slot > g(C.batchUnlock) + g(C.exitWindow), 1104); 
      const r = acct(3)!.data, V = chain.accts.get(new PublicKey(cfg.subarray(136, 168)).toBase58())!.data, P = chain.accts.get(new PublicKey(cfg.subarray(200, 232)).toBase58())!.data;
      need(u(V, 264) === 0n || u(r, 88) === 0n || (u(r, 88) * (u(P, 88) + u(P, 16))) / u(V, 152) <= u(r, 120), 1115); // the queue forfeits
      u64(r, 88, 0n); u64(r, 120, 0n); set(C.pvQueued, 0n); set(C.exitCapExp, 0n); set(C.batchActive, 0n); return; }
    case 9: {
      const t = acct(1); need(!!t, 1011); const tk = t!.data, dest = acct(3), cash = acct(4)!.data; need(!!dest, 1013);
      need(g(C.extActive) !== 0n, 1113); need(new PublicKey(cfg.subarray(C.cashTok, C.cashTok + 32)).equals(key(4)), 1013); credit(cash);
      if (g(C.extActive) !== 2n) need(ix.keys[2].isSigner && ix.data.length >= 9, 1112);
      need(launched(tk), 1101); if (tk[5] === 0) materialize(tk);
      need(u(tk, 120) === 0n, 1111);
      const x = u(tk, 104), sh = g(C.extSharesRem), part = (rem: bigint) => (sh === 0n ? rem : mat(x, sh, rem)); need(x <= sh, 1011);
      const due = part(g(C.extCashRem)), owed = part(g(C.extCap)); need(due >= (ix.data.length >= 9 ? u(ix.data, 1) : 0n), 1009);
      pay(cash, dest!.data, due); set(C.extCap, g(C.extCap) - owed); set(C.extSharesRem, sh - x); set(C.extCashRem, g(C.extCashRem) - due); close(1);
      set(C.extOpen, g(C.extOpen) - 1n); if (g(C.extOpen) === 0n) set(C.extActive, 0n);
      return;
    }
    case 10: {
      settle(acct(1)!.data); need(g(C.extActive) !== 0n, 1113); need(!key(2).equals(key(3)), 109);
      const src = acct(2)!.data, cash = acct(3)!.data; pay(src, cash, u(src, 64)); credit(cash); return;
    }
    case 11: {
      const tk = acct(1)!.data; need(tk[5] === 0 && launched(tk), 1101); materialize(tk);
      const back = u(tk, 120); if (back > 0n) { const to = ix.keys.length > 4 ? acct(4) : undefined; need(!!to && to.data[108] === 1 && tk.subarray(40, 72).equals(to.data.subarray(32, 64)), 1013); pay(null, acct(4)!.data, back); u64(tk, 120, 0n); }
      if (u(tk, 104) === 0n && g(C.extActive) === 0n) close(1);
      return;
    }
    default: return;
  }
}

export const DELAY = 6n, SEEN = 990n, WEEK = 1_512_000n;
/** a batch of one withdrawal (60,000 lower-risk shares = 120 vault shares, owed 120,000 atoms) that the vault settled into `strays` / the cash account */
export const settledWorld = (user: PublicKey, o: { recorded?: boolean; cash?: bigint; strays?: bigint[]; slot?: bigint; earn?: EarnOpts } = {}) => {
  const recorded = o.recorded ?? true;
  const w = earnWorld({ slot: o.slot ?? 1000n, delay: DELAY, capital: 1_880_000n, grpSeqS: 1n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, ...(recorded ? { extActive: 1n } : { batchActive: 1n, batchUnlock: 900n, tktPv: 120n }), ...o.earn });
  const cash = k(), ticket = k(), pda = companions.earnTranche.deriveTranchePda(w.program, w.cfg)[0];
  w.chain.put(ata(w.quote, user), TOKEN_PROGRAM_ID, tokenAcct(w.quote, user, 0n));
  w.chain.patch(w.receipt, (b) => u64(b, 72, 1_880n));
  w.chain.patch(w.vault, (b) => u64(b, 152, 1_880n));
  w.chain.patch(w.cfg, (b) => {
    cash.toBuffer().copy(b, C.cashTok); u64(b, 448, 1n); /* open tickets */ u64(b, 328, 1_460_000n); /* higher-risk shares: supply, dead ones and those set aside */ u64(b, C.recExp, recorded ? 1_880n : 2_000n);
    if (recorded) { u64(b, C.extOpen, 1n); u64(b, C.extSharesRem, 120n); u64(b, C.extCap, 120_000n); u64(b, C.extSlot, SEEN); } else { u64(b, C.launchedOpen, 1n); u64(b, C.pvQueued, 120n); u64(b, C.exitCapExp, 120_000n); }
  });
  w.chain.put(cash, TOKEN_PROGRAM_ID, tokenAcct(w.quote, pda, o.cash ?? 0n));
  const strays = (o.strays ?? []).map((x) => { const a = k(); w.chain.put(a, TOKEN_PROGRAM_ID, tokenAcct(w.quote, pda, x)); return a; });
  w.chain.put(ticket, w.program, ticketAcct({ cls: 0, cfg: w.cfg, owner: user, shares: 60_000n, no: 1n }));
  return { w, ticket, id: ticket.toBase58(), strays, cash };
};
