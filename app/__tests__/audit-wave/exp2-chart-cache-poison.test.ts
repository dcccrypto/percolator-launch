import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const POOL_AB = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE"; // Orca SOL/USDC
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL_MINT = "So11111111111111111111111111111111111111112";
const OTHER_POOL = "7qbRF6YsyGuLUVs6Y1q64bdVrfe4ZcUUz1JRdoVNUJnm";
const OTHER_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"; // BONK

describe("Idea #1: Cross-token chart cache poisoning in /api/chart/[mint]", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("1-repro: querying USDC first poisons candleCache for SOL (which shares the same top pool) — permanently with ?before=", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/tokens/${USDC_MINT}`) || url.includes(`/tokens/${SOL_MINT}`)) {
        return new Response(JSON.stringify({
          data: { relationships: { top_pools: { data: [{ id: `solana_${POOL_AB}` }] } } },
          included: [{ id: `solana_${POOL_AB}`, attributes: { address: POOL_AB } }],
        }), { status: 200 });
      }
      if (url.includes(`/pools/${POOL_AB}/ohlcv/`) && url.includes(`token=${USDC_MINT}`)) {
        return new Response(JSON.stringify({
          data: { attributes: { ohlcv_list: [[1700000000, 1.0, 1.001, 0.999, 1.0, 500000]] } },
        }), { status: 200 });
      }
      if (url.includes(`/pools/${POOL_AB}/ohlcv/`) && url.includes(`token=${SOL_MINT}`)) {
        return new Response(JSON.stringify({
          data: { attributes: { ohlcv_list: [[1700000000, 180.0, 185.0, 178.0, 182.5, 900000]] } },
        }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { GET } = await import("@/app/api/chart/[mint]/route");

    // 1. Attacker queries USDC with ?before=1700003600 (cached with TTL=Infinity & Cache-Control: immutable)
    const r1 = await GET(
      new NextRequest(`https://devnet.percolator.trade/api/chart/${USDC_MINT}?timeframe=hour&aggregate=1&limit=100&before=1700003600`),
      { params: Promise.resolve({ mint: USDC_MINT }) },
    );
    const j1 = await r1.json();
    expect(j1.candles[0].close).toBe(1.0);

    // 2. Victim queries SOL with the same ?before=1700003600
    const r2 = await GET(
      new NextRequest(`https://devnet.percolator.trade/api/chart/${SOL_MINT}?timeframe=hour&aggregate=1&limit=100&before=1700003600`),
      { params: Promise.resolve({ mint: SOL_MINT }) },
    );
    const j2 = await r2.json();

    // Expected: SOL chart gets SOL's $182.50 candles, NEVER USDC's $1.00 cached candles!
    expect(j2.candles[0].close).toBe(182.5);
  });

  it("1-control: querying SOL directly on a cold cache (or a token with a distinct pool) returns SOL's $182.50 candles", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/tokens/${SOL_MINT}`)) {
        return new Response(JSON.stringify({
          data: { relationships: { top_pools: { data: [{ id: `solana_${POOL_AB}` }] } } },
          included: [{ id: `solana_${POOL_AB}`, attributes: { address: POOL_AB } }],
        }), { status: 200 });
      }
      if (url.includes(`/tokens/${OTHER_MINT}`)) {
        return new Response(JSON.stringify({
          data: { relationships: { top_pools: { data: [{ id: `solana_${OTHER_POOL}` }] } } },
          included: [{ id: `solana_${OTHER_POOL}`, attributes: { address: OTHER_POOL } }],
        }), { status: 200 });
      }
      if (url.includes(`/pools/${POOL_AB}/ohlcv/`) && url.includes(`token=${SOL_MINT}`)) {
        return new Response(JSON.stringify({
          data: { attributes: { ohlcv_list: [[1700000000, 180.0, 185.0, 178.0, 182.5, 900000]] } },
        }), { status: 200 });
      }
      if (url.includes(`/pools/${OTHER_POOL}/ohlcv/`) && url.includes(`token=${OTHER_MINT}`)) {
        return new Response(JSON.stringify({
          data: { attributes: { ohlcv_list: [[1700000000, 0.00002, 0.00003, 0.00001, 0.000025, 100]] } },
        }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { GET } = await import("@/app/api/chart/[mint]/route");
    const r = await GET(
      new NextRequest(`https://devnet.percolator.trade/api/chart/${SOL_MINT}?timeframe=hour&aggregate=1&limit=100&before=1700003600`),
      { params: Promise.resolve({ mint: SOL_MINT }) },
    );
    const j = await r.json();
    expect(j.candles[0].close).toBe(182.5);
  });
});
