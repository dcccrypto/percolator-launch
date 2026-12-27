// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { MarketImg, MarketName, TokenImg, marketFacts } from "@/components/lean/app/TokenImg";

afterEach(cleanup);
const mint = Keypair.generate().publicKey.toBase58();

describe("a token's picture", () => {
  it("comes from our own server, with the letter underneath; a picture that fails leaves the letter", () => {
    const { container } = render(<TokenImg mint={mint} symbol="PENGU" />);
    const img = container.querySelector("img")!; expect(img.getAttribute("src")).toBe(`/api/lean/token-icon/${mint}`);
    const letter = () => screen.getByTestId("token-img").getAttribute("data-letter"); expect(letter()).toBe("P"); expect(screen.getByTestId("token-img").textContent).toBe("");
    fireEvent.error(img); expect(container.querySelector("img")).toBeNull(); expect(letter()).toBe("P");
  });
  it("no mint: the letter alone; a user's market that calls itself SOL gets no major's picture", () => {
    const { container } = render(<MarketImg it={{ asset: "SOL" }} />); expect(container.querySelector("img")).toBeNull(); cleanup();
    expect(render(<MarketImg it={{ asset: "SOL", official: true }} />).container.querySelector("img")!.getAttribute("src")).toContain("So111");
  });
  it("the name's small address, and the facts that tell two markets apart", () => {
    render(<div data-testid="n"><MarketName name="PENGU · 8d6E" /></div>); expect(screen.getByTestId("n").textContent).toBe("PENGU· 8d6E");
    const creator = Keypair.generate().publicKey;
    expect(marketFacts({ trading: { stage: "ready", lpEquity: 8_000_000_000n, lpAuth: null }, creator })).toBe(`vault $8,000 · by ${creator.toBase58().slice(0, 4)}…${creator.toBase58().slice(-4)}`);
    expect(marketFacts({})).toBe("");
  });
});
