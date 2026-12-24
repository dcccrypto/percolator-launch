"use client";

import { errorText } from "@/lib/error-text";
import { useState, useCallback } from "react";
import { PublicKey } from "@solana/web3.js";
import type { AccountMeta, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddress, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  parseHeader,
  parseConfig,
  parseWrapperConfigV17,
  V17_HEADER_LEN,
  encodeCloseSlab,
  ACCOUNTS_CLOSE_SLAB,
  encodeResolveMarket,
  ACCOUNTS_RESOLVE_MARKET,
  buildAccountMetas,
  buildIx,
  deriveVaultAuthority,
} from "@percolatorct/sdk";
import { useWalletCompat, useConnectionCompat } from "@/hooks/useWalletCompat";
import { planCloseMarket } from "@/lib/close-market-plan";
import { readAndPlanPreResolve } from "@/lib/pre-resolve";
import { getConfig } from "@/lib/config";
import { DEVNET_PROGRAM_IDS } from "@/lib/program-ids";
import { parseMarketCreationError } from "@/lib/parseMarketError";
import { closeInOneApproval, closeSlabState, PRESIGNED_CLOSE_RESENDS, type CloseSlabState } from "@/lib/limits/close-slab";
import type { Connection } from "@solana/web3.js";
import { COPY } from "@/lib/limits/copy";
import { CLEANUP_CU, planOwnCleanupForOneApproval } from "@/lib/limits/own-portfolio-cleanup";
import { broadcastSignedTx, buildBatchTx, getFreshBlockhash, getPriorityFee, sendTx, signAllCompat, simulateForGate, SimulationRefusal } from "@/lib/tx";

import { WRAPPER_ERR } from "@/lib/wrapper-errors";
import { plainMessage } from "@/lib/limits/user-message";
import { isWrapperAccount } from "@/lib/v22/layout";
import { CLOSE_SLAB_AUX_RENT_OPEN_ERROR_V22, fetchCloseSlabAuxTailV22 } from "@/lib/v22/sdk/close-slab-aux-v22";
import { resolveMarketGeometry } from "@/lib/v22/sdk/layout";
import { V22_CLOSE_AUX_RENT_COPY, V22_CLOSE_AUX_RENT_REFUSED_COPY } from "@/lib/v22/close-aux-copy";
import { parseAssetOracleProfileV17 as parseAssetOracleProfileV17V22 } from "@/lib/v22/sdk/slab";
import { EARN_FLOOR_COPY, earnDeadShareFloorPresent, othersWithPositions } from "@/lib/v22/resolved-claims";
import { staleResolveStatusV22 } from "@/lib/v22/stale-resolve";
import { decodeResolvedPortfolio } from "@/lib/limits/decode";
import { looksEmpty } from "@/lib/limits/resolved-exit";
import { KIND_PORTFOLIO } from "@/lib/limits/constants";
import { deriveLpVaultRegistry } from "@percolatorct/sdk";
import { readAssetControlSeqs, readMarketGroupHeader } from "@/lib/v18-wire";
/** prog #816: Custom 137 CloseSlabAuxRentOpen, caught BEFORE anything was signed or sent ("Nothing was sent"). */
export const CLOSE_AUX_RENT_COPY = V22_CLOSE_AUX_RENT_COPY;
/** prog #816: Custom 137 seen after the batch was signed and broadcast (fee paid; earlier batch txs may have landed). */
export const CLOSE_AUX_RENT_REFUSED_COPY = V22_CLOSE_AUX_RENT_REFUSED_COPY;

const NATIVE_MINT_V22 = new PublicKey("So11111111111111111111111111111111111111112");

/**
 * CloseSlab trailing accounts for a v2.2 wrapper market, appended after the six fixed accounts.
 *
 * The handler reads two positional optionals by index, only when the close retires unbudgeted residue: [6] the
 * primary mint (burn), and on a native (wSOL) mint [7] the asset-0 insurance authority's ATA (escheat). Surplus
 * accounts are ignored, and the aux-PDA scan (`close_slab_close_aux_pdas`, accounts[6..]) matches by derived key,
 * so the positional accounts are ALWAYS sent first: a market that retires residue no longer fails for want of
 * [6]/[7] (the pre-#816 6-account close did). Then the aux PDAs (lib/v22/sdk/close-slab-aux-v22, mirroring the
 * program's `close_slab_aux_accounts`).
 *
 * `insurance_authority` comes from the vendored v2.2 SDK profile parser (`parseAssetOracleProfileV17`, asset 0).
 *
 * Returns "missing" when a recorded CreatorFeePayee could not be found (the close would refuse 137). An unreadable
 * marker still sends the positional accounts; the program then refuses 137 if an aux PDA was recorded and the
 * catch maps it.
 *
 * NOT SUPPORTED (unchanged by #816): secondary-collateral markets, whose [6]/[7] are the secondary vault/dest and
 * whose primary mint sits at [8].
 */
export async function closeSlabAuxTail(
  connection: Pick<Connection, "getAccountInfo" | "getMultipleAccountsInfo">,
  programId: PublicKey,
  slab: PublicKey,
  data: Uint8Array,
  collateralMint: PublicKey,
): Promise<AccountMeta[] | "missing"> {
  const w = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
  const positional = [w(collateralMint)];
  if (collateralMint.equals(NATIVE_MINT_V22)) {
    try {
      const g = resolveMarketGeometry(data, { parser: "closeSlabAuxTail", strictLength: false });
      const { insuranceAuthority } = parseAssetOracleProfileV17V22(data, g.slotOff(0) + g.layout.wrapperSlot.oracleProfile);
      positional.push(w(getAssociatedTokenAddressSync(NATIVE_MINT_V22, insuranceAuthority, true)));
    } catch (e) {
      console.warn("[useCloseMarket] asset-0 profile unreadable; sending the close without the native escheat account:", e);
    }
  }
  let tail: Awaited<ReturnType<typeof fetchCloseSlabAuxTailV22>>;
  try {
    tail = await fetchCloseSlabAuxTailV22(connection, programId, slab, { marketData: data, commitment: "confirmed" });
  } catch (e) {
    console.warn("[useCloseMarket] aux-rent marker unreadable; sending the close without aux PDAs:", e);
    return positional;
  }
  if (tail.missingCreatorFeePayees > 0) return "missing";
  return [...positional, ...tail.metas];
}

/** Slab state after `sig`, read at (at least) the tx's slot so a cached pre-close read can't answer. */
export async function readCloseSlabStateAfter(
  connection: { getSignatureStatuses: Connection["getSignatureStatuses"]; getAccountInfo: Connection["getAccountInfo"] },
  slab: PublicKey,
  sig: string,
): Promise<CloseSlabState> {
  try {
    const st = await connection.getSignatureStatuses([sig]);
    const slot = st.value[0]?.slot;
    const info = await connection.getAccountInfo(
      slab,
      slot == null ? "confirmed" : { commitment: "confirmed", minContextSlot: slot },
    );
    return closeSlabState(info ? new Uint8Array(info.data) : null);
  } catch {
    return "unknown";
  }
}

/**
 * CloseSlab (IX_TAG.CloseSlab = 13) instruction in percolator-prog.
 * Accounts: [admin(signer, writable), slab(writable)]
 * Data: encodeCloseSlab() — 1 byte
 *
 * Requirements:
 * - Admin must sign (on-chain guard — mismatch = guaranteed rejection)
 * - Vault balance must be zero
 * - Insurance balance must be zero
 * - No open user accounts
 * - dust_base must be zero
 *
 * SECURITY: This hook reads the on-chain slab header and validates that the
 * connected wallet is the market admin BEFORE building or sending any tx.
 * Non-admin callers get a clear error with zero fees wasted.
 */

interface CloseResult {
  signature: string;
  reclaimedLamports: number;
}

export function useCloseMarket() {
  const walletCompat = useWalletCompat();
  const { connection } = useConnectionCompat();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * Close a slab and reclaim rent.
   * Only works if the connected wallet is the market admin AND
   * vault/insurance are empty with no open user accounts.
   *
   * @param slabAddress - The slab account public key
   * @param programIdOverride - Optional program ID (auto-detected from slab owner if omitted)
   */
  const closeSlab = useCallback(
    async (slabAddress: string, programIdOverride?: string): Promise<CloseResult | null> => {
      if (!walletCompat.publicKey || !walletCompat.signTransaction) {
        setError("Wallet not connected");
        return null;
      }

      setLoading(true);
      setError(null);

      try {
        const slabPk = new PublicKey(slabAddress);

        // Fetch the slab account
        const accountInfo = await connection.getAccountInfo(slabPk);
        if (!accountInfo) {
          // Account doesn't exist — nothing to reclaim.
          localStorage.removeItem("percolator-pending-slab-keypair");
          setError("Slab account no longer exists (already reclaimed or rolled back).");
          setLoading(false);
          return null;
        }

        // --- SECURITY GUARD: parse header/config and verify admin before sending any tx ---
        let slabAdmin: PublicKey;
        try {
          const data = new Uint8Array(accountInfo.data);
          if (isWrapperAccount(data)) {
            // v17: admin is in WrapperConfigV17.marketauth (at V17_HEADER_LEN offset)
            const cfg = parseWrapperConfigV17(data, V17_HEADER_LEN);
            slabAdmin = cfg.marketauth;
          } else {
            // v12: admin is in the slab header
            const header = parseHeader(accountInfo.data);
            slabAdmin = header.admin;
          }
        } catch {
          // parseHeader / parseWrapperConfigV17 throws when magic bytes are wrong (uninitialised slab).
          // CloseSlab (tag 13) requires an initialised slab — use ReclaimSlabRent
          // (tag 52 / useReclaimSlabRent) for uninitialised slabs instead.
          setError(
            "This slab is not yet initialised. Use the ReclaimSlabRent flow to recover SOL from an uninitialised slab."
          );
          setLoading(false);
          return null;
        }

        if (!slabAdmin.equals(walletCompat.publicKey)) {
          setError(
            "Only the market admin can close this slab. " +
            `Admin: ${slabAdmin.toBase58().slice(0, 8)}… — ` +
            "connect the admin wallet to proceed."
          );
          setLoading(false);
          return null;
        }
        // --- END SECURITY GUARD ---

        const reclaimableLamports = accountInfo.lamports;
        const programId = programIdOverride
          ? new PublicKey(programIdOverride)
          : accountInfo.owner;

        // beta.32: ACCOUNTS_CLOSE_SLAB expanded to 6 accounts:
        // dest (admin/signer), slab, vault, vaultAuthority, destAta, tokenProgram
        const data = new Uint8Array(accountInfo.data);
        let vaultPubkey: PublicKey;
        let collateralMint: PublicKey;
        if (isWrapperAccount(data)) {
          // v17: vaultPubkey is derived (not stored), collateralMint from WrapperConfigV17
          const v17cfg = parseWrapperConfigV17(data, V17_HEADER_LEN);
          collateralMint = v17cfg.collateralMint;
          // vault ATA is derived from vaultAuthority PDA
          const [va] = deriveVaultAuthority(programId, slabPk);
          const { getAssociatedTokenAddressSync } = await import("@solana/spl-token");
          vaultPubkey = getAssociatedTokenAddressSync(collateralMint, va, true);
        } else {
          const slabConfig = parseConfig(accountInfo.data);
          vaultPubkey = slabConfig.vaultPubkey;
          collateralMint = slabConfig.collateralMint;
        }
        const [vaultAuthority] = deriveVaultAuthority(programId, slabPk);
        const destAta = await getAssociatedTokenAddress(collateralMint, walletCompat.publicKey);

        // v18: a Live market (every half-created one) must be resolved before
        // CloseSlab will accept it — see lib/close-market-plan.ts. v12 slabs have
        // no such lifecycle (and no authority-epoch lane: 0n).
        // v2.2 Earn market (FC-B5): CloseSlab refuses with Custom 21 for ever while the Earn vault's dead-share-floor bucket is funded,
        // on every Earn market. Say so BEFORE anything is signed, and point at the settle flow instead of a close that cannot land.
        if (earnDeadShareFloorPresent(data) === true) {
          setError(EARN_FLOOR_COPY.line);
          setLoading(false);
          return null;
        }
        let authorityEpoch = 0n;
        let resolveIx: ReturnType<typeof buildIx> | null = null;
        let preResolveCranks: TransactionInstruction[] = [];
        let cleanupGroups: TransactionInstruction[][] = [];
        if (isWrapperAccount(data)) {
          const plan = planCloseMarket(data);
          if (!plan.ok) {
            setError(
              "Cannot reclaim: this market already holds user capital or open accounts, so it " +
              "can't be closed from here. Resume creation to finish it instead."
            );
            setLoading(false);
            return null;
          }
          authorityEpoch = plan.authorityEpoch;
          // E2E B12: on an already-RESOLVED market, CloseSlab needs materialized_portfolio_count
          // == 0, and CloseResolved alone does not dematerialize. Close the wallet's OWN
          // portfolios first (owner-signed 30 / 46 -> 8), each sim-gated, then re-check.
          // UX WP-9: the cleanups are PLANNED here (each sim-gated) and signed with the CloseSlab
          // tx in the one approval below, instead of one surprise prompt each.
          if (!plan.resolve) {
            const cleanup = await planOwnCleanupForOneApproval({
              connection,
              programId,
              market: slabPk,
              owner: walletCompat.publicKey,
              collateralMint,
              vaultToken: vaultPubkey,
              vaultAuthority,
            });
            if (!cleanup.ok) {
              setError(COPY.reclaimCleanup[cleanup.reason](cleanup.remaining !== undefined ? String(cleanup.remaining) : ""));
              setLoading(false);
              return null;
            }
            cleanupGroups = cleanup.groups;
          }
          if (plan.resolve) {
            // P0b pre-resolve gate (fee-flow audit F4): crank the Live-only LP (78) and
            // staker (87 → stake 12) legs in THIS tx before ResolveMarket, and refuse
            // when a leg is owed that can't be cranked or the creator's own fees are
            // unclaimed — CloseSlab would burn them. lib/pre-resolve.ts.
            const gate = await readAndPlanPreResolve(connection, {
              programId,
              stakeProgramId: new PublicKey((getConfig() as { vaultProgramId?: string }).vaultProgramId ?? DEVNET_PROGRAM_IDS.stake),
              cranker: walletCompat.publicKey,
              market: slabPk,
              marketData: data,
            });
            if (gate.blockers.length > 0) {
              setError(`Cannot reclaim yet: ${gate.blockers.join(" ")}`);
              setLoading(false);
              return null;
            }
            for (const w of gate.warnings) console.warn("[useCloseMarket] pre-resolve:", w);
            preResolveCranks = gate.cranks;
            resolveIx = buildIx({
              programId,
              keys: buildAccountMetas(ACCOUNTS_RESOLVE_MARKET, {
                admin: walletCompat.publicKey,
                market: slabPk,
              }),
              data: encodeResolveMarket({
                assetGenerationFrontier: plan.resolve.assetGenerationFrontier,
                authorityEpoch,
              }),
            });
          }
        }

        // Build CloseSlab instruction via SDK encode helpers
        const ix = buildIx({
          programId,
          keys: buildAccountMetas(ACCOUNTS_CLOSE_SLAB, {
            dest: walletCompat.publicKey,
            slab: slabPk,
            vault: vaultPubkey,
            vaultAuthority,
            destAta,
            tokenProgram: TOKEN_PROGRAM_ID,
          }),
          // v18: CloseSlab is CAS-bound to asset 0's authority_epoch lane — pass
          // the LIVE current value (not +1). v12 slabs have no such lane (0n).
          data: encodeCloseSlab(authorityEpoch),
        });
        // prog #816 (6814fad9): CloseSlab also closes the market's aux PDAs (InsuranceUnits, LP-vault registry,
        // CreatorFeePayee) and refuses Custom 137 while one recorded in asset 0's marker is not passed.
        if (isWrapperAccount(data)) {
          const auxTail = await closeSlabAuxTail(connection, programId, slabPk, data, collateralMint);
          if (auxTail === "missing") {
            setError(CLOSE_AUX_RENT_COPY);
            setLoading(false);
            return null;
          }
          ix.keys.push(...auxTail);
        }

        // UX WP-9 (audit §3.11, MM-2): ONE approval. The own-portfolio cleanups, the main tx
        // (pre-resolve cranks + ResolveMarket + CloseSlab, or CloseSlab alone) and
        // PRESIGNED_CLOSE_RESENDS CloseSlab copies are signed together; a copy is broadcast only
        // while the slab still reads as a live market (P1 F4: CloseSlab can return Ok WITHOUT
        // closing — a fee-leg re-book). The v17 wrapper needs the full heap frame first
        // (buildBatchTx adds it); 1.4M covers the pre-resolve cranks (≤ 250k).
        const payer = walletCompat.publicKey;
        const [blockhash, fee] = await Promise.all([getFreshBlockhash(connection, true), getPriorityFee(connection)]);
        const mk = (instructions: TransactionInstruction[], units: number, i: number) =>
          buildBatchTx({ instructions, computeUnits: units, priorityFeeMicroLamports: fee + i, blockhash, feePayer: payer });
        const mainIxs = [...preResolveCranks, ...(resolveIx ? [resolveIx] : []), ix];
        // Pre-sign verdict on what can be simulated now (the cleanups were simulated when planned;
        // with cleanups pending, CloseSlab can only succeed after them, so it is not simulated).
        if (cleanupGroups.length === 0) {
          const g = await simulateForGate(connection, payer, mainIxs);
          if (g.err) throw new SimulationRefusal(g.err, g.logs, g.simulated);
        }
        const closed = await closeInOneApproval({
          cleanup: cleanupGroups.map((g, i) => mk(g, CLEANUP_CU, i)),
          main: mk(mainIxs, 1_400_000, cleanupGroups.length),
          resends: Array.from({ length: PRESIGNED_CLOSE_RESENDS }, (_, i) => mk([ix], 1_400_000, cleanupGroups.length + 1 + i)),
          signAll: (txs) => signAllCompat(walletCompat, txs),
          broadcast: (t) => broadcastSignedTx(connection, t),
          readState: (s) => readCloseSlabStateAfter(connection, slabPk, s),
          rebookedMessage: COPY.closeRebooked,
        });
        let sig = closed.signature;


        // Clean up localStorage
        localStorage.removeItem("percolator-pending-slab-keypair");

        setLoading(false);
        return { signature: sig, reclaimedLamports: reclaimableLamports };
      } catch (err: unknown) {
        const msg = errorText(err);

        // Parse common CloseSlab failures
        if (msg === COPY.closeRebooked) {
          setError(msg);
        } else if (new RegExp(`custom program error:\\s*0x${CLOSE_SLAB_AUX_RENT_OPEN_ERROR_V22.toString(16)}\\b`, "i").test(msg) || msg.includes("CloseSlabAuxRentOpen")) {
          // prog #816: Custom 137, an aux PDA the market recorded was not passed (raced a new one, or an RPC lagged).
          // The pre-sign simulation refusing means nothing was signed or sent; anything later was broadcast (a refused
          // tx pays its fee, and the cleanups / resolve before it may have landed).
          setError(err instanceof SimulationRefusal ? CLOSE_AUX_RENT_COPY : CLOSE_AUX_RENT_REFUSED_COPY);
        } else if (msg.includes("0xd") || msg.includes("EngineInsufficientBalance")) {
          setError(
            "Cannot close: the slab vault or insurance fund still has tokens. " +
            "Complete market creation to use those funds, or contact support to drain them."
          );
        } else if (msg.includes("0x10") || msg.includes("AccountNotFound")) {
          setError("Cannot close: there are still open user accounts on this market.");
        } else if (msg.includes("User rejected") || msg.includes("WalletSign")) {
          setError("Transaction cancelled.");
        } else if (new RegExp(`custom program error:\\s*0x${WRAPPER_ERR.EngineLockActive.toString(16)}\\b`, "i").test(msg) || msg.includes("EngineLockActive")) {
          // 0x15 = Custom(21) = EngineLockActive: CloseSlab's preconditions aren't met.
          // It is not a transient lock — waiting never helps. The Live-market case is
          // handled above (ResolveMarket is prepended), and capital/portfolios are
          // caught before sending, so what remains is the LP-vault backing floor a
          // market gets once its Earn vault exists — CloseSlab refuses that by design.
          setError(
            "Cannot close this market: the program refuses while it is live, still holds accounts, or has an Earn vault. " +
            "A v2.2 Earn market can never be closed, so its rent is not reclaimable."
          );
        } else {
          // Any other custom-program-error code: reuse the same decoder the create-market
          // wizard uses (SDK PERCOLATOR_ERRORS hint table) instead of dumping the raw
          // simulation log, so an unrecognised code still gets a real explanation where
          // possible rather than an opaque "custom program error: 0xNN".
          // UX WP-1: the one resolver first; the create-market decoder only for codes it
          // does not own, and never raw simulation text.
          const decoded = parseMarketCreationError(err);
          setError(
            plainMessage(err, { surface: "close-market" }, () =>
              decoded.startsWith("Transaction failed:") ? "Something went wrong. It may still have gone through, so check your positions and balances before you try again." : decoded,
            )
          );
        }

        setLoading(false);
        return null;
      }
    },
    [walletCompat, connection],
  );

  /**
   * Settle (resolve) a market the connected wallet administers, without closing it: the first half of "settle and withdraw everything".
   * Pre-resolve cranks (the Live-only LP and staker fee legs) and ResolveMarket (tag 19) go in ONE approval, simulated first; a
   * Resolved market is left alone. Everything after that (positions, Earn, stake) is claimed from the market page. Used for v2.2
   * Earn markets, where CloseSlab can never run (FC-B5), so there is no rent to reclaim and settling is the way out.
   */
  const settleMarket = useCallback(
    async (slabAddress: string): Promise<{ signature: string | null; route?: "stale" } | null> => {
      if (!walletCompat.publicKey || !walletCompat.signTransaction) {
        setError("Wallet not connected");
        return null;
      }
      setLoading(true);
      setError(null);
      try {
        const slabPk = new PublicKey(slabAddress);
        const info = await connection.getAccountInfo(slabPk, "confirmed");
        if (!info) {
          setError("This market no longer exists.");
          return null;
        }
        const data = new Uint8Array(info.data);
        if (!isWrapperAccount(data)) {
          setError("This is not a v2.2 market, so it can't be settled from here.");
          return null;
        }
        const cfg = parseWrapperConfigV17(data, V17_HEADER_LEN);
        if (!cfg.marketauth.equals(walletCompat.publicKey)) {
          setError("Only the market admin can settle this market while its price is live. If its price has stopped, anyone can settle it from the market page.");
          return null;
        }
        const hdr = readMarketGroupHeader(data);
        if (hdr.mode === 1) return { signature: null }; // already Resolved: nothing to send
        if (hdr.mode !== 0) {
          // Recovery (2) is not settled: its own crank reaches Resolved. Nothing for the admin to send.
          setError(EARN_FLOOR_COPY.refuse.recovery);
          return null;
        }
        const programId = info.owner;
        // A matured stale window means anyone can settle it with tag 39 (the market page's Settle): the admin path is not for that.
        const slot = BigInt(await connection.getSlot("confirmed"));
        const st = staleResolveStatusV22(data, slot);
        if (st?.canResolve) {
          return { signature: null, route: "stale" }; // the caller sends the admin to the market page (tag 39)
        }
        // Admin resolve is for a market nobody else is trading in: refuse while anyone but this wallet and the Earn vault holds anything.
        let rows: { owner: string; empty: boolean }[];
        try {
          const accts = await connection.getProgramAccounts(programId, { commitment: "confirmed", filters: [{ memcmp: { offset: 16, bytes: slabPk.toBase58() } }] });
          rows = [];
          for (const { account } of accts) {
            const d = new Uint8Array(account.data);
            if (d[10] !== KIND_PORTFOLIO) continue;
            const v = decodeResolvedPortfolio(d);
            if (!v) throw new Error("unreadable portfolio");
            rows.push({ owner: new PublicKey(v.owner).toBase58(), empty: looksEmpty(v) });
          }
        } catch {
          setError(EARN_FLOOR_COPY.refuse.unreadable);
          return null;
        }
        const [registry] = deriveLpVaultRegistry(programId, slabPk);
        if (othersWithPositions(rows, walletCompat.publicKey.toBase58(), registry.toBase58()) > 0) {
          setError(EARN_FLOOR_COPY.refuse.others);
          return null;
        }
        const gate = await readAndPlanPreResolve(connection, {
          programId,
          stakeProgramId: new PublicKey((getConfig() as { vaultProgramId?: string }).vaultProgramId ?? DEVNET_PROGRAM_IDS.stake),
          cranker: walletCompat.publicKey,
          market: slabPk,
          marketData: data,
        });
        if (gate.blockers.length > 0) {
          setError(`Can't settle yet: ${gate.blockers.join(" ")}`);
          return null;
        }
        const resolveIx = buildIx({
          programId,
          keys: buildAccountMetas(ACCOUNTS_RESOLVE_MARKET, { admin: walletCompat.publicKey, market: slabPk }),
          data: encodeResolveMarket({ assetGenerationFrontier: hdr.nextMarketId, authorityEpoch: readAssetControlSeqs(data, 0).authorityEpoch }),
        });
        const instructions = [...gate.cranks, resolveIx];
        const g = await simulateForGate(connection, walletCompat.publicKey, instructions);
        if (g.err) throw new SimulationRefusal(g.err, g.logs, g.simulated);
        const signature = await sendTx({ connection, wallet: walletCompat, instructions, computeUnits: 1_400_000 });
        return { signature };
      } catch (err: unknown) {
        const msg = errorText(err);
        setError(
          /User rejected|WalletSign|reject|declin|cancel/i.test(msg)
            ? "Transaction cancelled."
            : plainMessage(err, { surface: "close-market" }, () => "Something went wrong. It may still have gone through, so check your positions and balances before you try again."),
        );
        return null;
      } finally {
        setLoading(false);
      }
    },
    [walletCompat, connection],
  );

  return { closeSlab, settleMarket, loading, error };
}
