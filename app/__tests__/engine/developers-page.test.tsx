/** @vitest-environment jsdom */
/** /developers: every program of the deployment config under a name a person can read, with what it does, its id and its source; our public repositories. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { SWRConfig } from "swr";

const TRANCHE_EARLIER = "21b235e8cc607026ff71a352ac3996f29a3dc82c2dc90782a31bfa6e5e0065df";
const NAMES = ["percolator", "oracle_adapter", "reward_module", "insurance_module", "propamm", "feed_relay", "launcher", "risk_controller", "buffer_tranche", "push_feed", "opening_stake"];
const manifest = { coreRev: "78333d06", programs: Object.fromEntries(NAMES.map((n) => [n, { id: `id-of-${n}`, sha256: n === "buffer_tranche" ? TRANCHE_EARLIER : "0".repeat(64) }])) };

vi.mock("@/lib/engine/config", async (orig) => ({ ...(await orig<object>()), leanDeploymentInline: () => JSON.stringify(manifest), leanDeploymentUrl: () => undefined }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => ({ adapter: {}, info: { programs: {}, cluster: "devnet", quoteDecimals: 6, quoteMint: { toBase58: () => "Mint" } }, error: null }) }));

import LeanDevelopers from "@/components/lean/app/pages/LeanDevelopers";

const show = () => render(<SWRConfig value={{ provider: () => new Map() }}><LeanDevelopers /></SWRConfig>);
afterEach(cleanup);

const LEAN = "https://github.com/dcccrypto/percolator-lean";
const row = (name: string) => screen.getAllByTestId("lean-dev-program").find((e) => e.getAttribute("data-name") === name)!;

describe("developers page", () => {
  it("each program has a readable name, one line about it, its id, an explorer link and its source", async () => {
    show(); await screen.findByText("id-of-opening_stake");
    expect(screen.getAllByTestId("lean-dev-program").map((e) => e.getAttribute("data-name"))).toEqual(NAMES);
    const titles = screen.getAllByTestId("lean-dev-program-title").map((e) => e.textContent);
    expect(titles).toEqual(["Engine", "Oracle", "Rewards", "Insurance", "Vault pricing", "Price relay", "Launcher", "Leverage", "Creator's first-loss stake", "Price feed", "Opening stake"]);
    for (const name of NAMES) {
      const r = within(row(name));
      expect(r.getByTestId("lean-dev-program-title").nextElementSibling!.textContent!.length).toBeGreaterThan(20);
      expect(r.getByText(`id-of-${name}`)).toBeTruthy();
      expect(r.getByRole("link", { name: /explorer/i }).getAttribute("href")).toContain(`id-of-${name}`);
    }
  });
  it("source: the engine's own programs at the revision the config names, the add-ons on the branch devnet is built from", async () => {
    show(); await screen.findByText("id-of-percolator");
    const src = (n: string) => within(row(n)).getByTestId("lean-dev-source").getAttribute("href");
    expect(src("percolator")).toBe(`${LEAN}/tree/78333d06/Percolator/Core`);
    expect(src("reward_module")).toBe(`${LEAN}/tree/78333d06/Percolator/Reward`);
    expect(src("propamm")).toBe(`${LEAN}/blob/78333d06/Percolator/PropAmm.lean`);
    expect(src("launcher")).toBe(`${LEAN}/blob/rw/launch/companions/Companions/Launcher.lean`);
    expect(src("opening_stake")).toBe(`${LEAN}/blob/rw/launch/companions/Companions/OpeningStake.lean`);
    // the build devnet runs of this one is from an earlier commit
    expect(src("buffer_tranche")).toBe(`${LEAN}/blob/196f6e99/companions/Companions/BufferTranche.lean`);
  });
  it("lists our public repositories and what this is built on, and the SDK link is the version the app is built with", async () => {
    show(); await screen.findByText("id-of-percolator");
    const links = screen.getAllByTestId("lean-dev-repo").map((e) => within(e).getByRole("link").getAttribute("href")!);
    const repos = links.map((l) => l.replace("https://github.com/", "").split("/").slice(0, 2).join("/"));
    expect(repos).toEqual(["dcccrypto/percolator-lean", "dcccrypto/percolator-launch", "dcccrypto/percolator-oracle-keeper", "dcccrypto/percolator-indexer", "dcccrypto/percolator-sdk", "dcccrypto/percolator-infra", "aeyakovenko/percolator-lean", "aeyakovenko/lean-svm"]);
    // the SDK the app vendors names its commit in its file name
    const vendored = /percolator-lean-[\w.-]+-([0-9a-f]{7})\.tgz/.exec((await import("../../package.json")).default.dependencies["@percolator/lean"])![1]!;
    expect(links.find((l) => l.includes("percolator-sdk"))).toMatch(new RegExp(`/tree/${vendored}[0-9a-f]*/lean$`));
    expect(screen.getByTestId("lean-dev-sdk").querySelector("a")!.getAttribute("href")).toBe(links.find((l) => l.includes("percolator-sdk")));
  });
});
