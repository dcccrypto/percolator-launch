// @vitest-environment happy-dom
/**
 * Repro + Control for Idea #9:
 * `EnableTradingBox` (`MarketLimitsPanel.tsx:30`) removed the form for `item.mint && stage === "no-risk"`
 * (linking to `/create`), while `LaunchTokenPanel.tsx:156` only renders `half.slice(0, 3)`!
 * A creator with 4+ unfinished token launches cannot open the 4th market from `/my-markets` (only a
 * link to `/create`) AND cannot see it on `/create` (silently truncated by `slice(0, 3)`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const mocks = vi.hoisted(() => ({
  wallet: { publicKey: null as any, signAllTransactions: undefined as any },
  unfinished: [] as any[],
}));

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => mocks.wallet }));
vi.mock("@/hooks/lean/addons/useTokenLaunch", () => ({
  useTokenLaunch: () => ({
    busy: false, stage: null, status: null, error: null, feed: null, offer: null, opened: null,
    unfinished: mocks.unfinished,
    quote: () => {}, launch: async () => {}, forget: () => {}, reset: () => {},
  }),
}));
vi.mock("@/components/lean/addons/TokenPicker", () => ({
  TokenPicker: () => <div data-testid="token-picker" />,
  TokenIcon: () => null,
  MintChip: () => null,
  TokenFactsLine: () => null,
}));

import { LaunchTokenPanel } from "@/components/lean/addons/LaunchTokenPanel";
import { EnableTradingBox } from "@/components/lean/addons/MarketLimitsPanel";

const k = () => Keypair.generate().publicKey, U = 1_000_000n;

describe("aw2-18: EnableTradingBox redirects token markets to /create while LaunchTokenPanel hides the 4th+ unfinished launch", () => {
  afterEach(() => cleanup());

  it("control: with 3 unfinished token launches, LaunchTokenPanel shows all 3 Finish launch banners", () => {
    const creator = k();
    mocks.wallet = { publicKey: creator, signAllTransactions: undefined };
    const unopened = Array.from({ length: 3 }, (_, i) => ({
      record: k().toBase58(), market: k().toBase58(), mint: k().toBase58(), symbol: `TKN${i + 1}`,
    }));
    render(<LaunchTokenPanel ctx={{} as any} usdcBalance={5_000n * U} unopened={unopened} />);
    expect(screen.getByTestId(`launch-unfinished-${unopened[2]!.record}`)).toBeTruthy();
  });

  it("repro: 4th unfinished token market has no open form in EnableTradingBox (redirects to /create) AND is silently truncated on /create by half.slice(0, 3)", () => {
    const creator = k();
    mocks.wallet = { publicKey: creator, signAllTransactions: undefined };
    const unopened = Array.from({ length: 4 }, (_, i) => ({
      record: k().toBase58(), market: k().toBase58(), mint: k().toBase58(), symbol: `TKN${i + 1}`,
    }));
    // On /my-markets, EnableTradingBox for the 4th market gives ONLY a link to /create (no open button)
    const item4 = {
      address: k(), mint: unopened[3]!.mint, creator, trading: { stage: "no-risk" },
      margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n, maxMoveBps: 90n },
    } as any;
    const { unmount } = render(<EnableTradingBox item={item4} id="m4" busy={false} wallet={creator} onEnable={async () => {}} />);
    expect(screen.getByTestId("enable-finish-m4").getAttribute("href")).toBe("/create");
    unmount();

    // Creator follows the link to /create: the 4th unfinished market is HIDDEN by half.slice(0, 3)!
    render(<LaunchTokenPanel ctx={{} as any} usdcBalance={5_000n * U} unopened={unopened} />);
    expect(screen.queryByTestId(`launch-unfinished-${unopened[3]!.record}`)).not.toBeNull();
  });
});
