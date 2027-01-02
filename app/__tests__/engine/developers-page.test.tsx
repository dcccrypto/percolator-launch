/** @vitest-environment jsdom */
/** /developers: every program of the deployment config under a name a person can read, with what it does, its id and its source; our public repositories. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { SWRConfig } from "swr";

/** the hashes of the programs devnet runs, as the deployment config gives them */
const SHA: Record<string, string> = {
  percolator: "905cf26507644ffd24f839e3cec3c146711e820343cd65a7ed5d6fd9949727ea", oracle_adapter: "51208560e6885952cf21046446ed3ea68bff462ad888ee1e8c9c1e94d367587e", reward_module: "93d033e7fd219c386f15534156644795fe4ffd83cf1fd1fdee65f585dfcc866c",
  insurance_module: "16eca38d2aa3af631403843891e19db3b5f96661ac42001b67f7ced58bd59898", propamm: "034f6545c924ad90d0b814487cdcbaf87975618d6d8ba8273e7c760cee81ca65", feed_relay: "8b6cb2c02913fd48fefdf185f7e3dc80c78809932727e9933ee385f241f48041",
  launcher: "956022973dd228cf3abb12bb027bcf227620f69845074b46bf332d1c2b1c7730", risk_controller: "b2caba494a366e7289ee564d79badfa54f8b27e20ef02e067e0157900a4d8414", buffer_tranche: "21b235e8cc607026ff71a352ac3996f29a3dc82c2dc90782a31bfa6e5e0065df",
  push_feed: "f93d7ae600bceaf63e6f830150be1b9c944dbd6f9ef815efa7451e195eeafa2d", opening_stake: "e0e3b826ca7d9dfbcf8b0e8454d79362bc88192a68146cb3f0dfbf3f9c09f0b6",
};
const NAMES = Object.keys(SHA);
const config = vi.hoisted(() => ({ sha: {} as Record<string, string> }));
const manifest = () => ({ coreRev: "78333d06", programs: Object.fromEntries(NAMES.map((n) => [n, { id: `id-of-${n}`, sha256: config.sha[n] }])) });

vi.mock("@/lib/engine/config", async (orig) => ({ ...(await orig<object>()), leanDeploymentInline: () => JSON.stringify(manifest()), leanDeploymentUrl: () => undefined }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => ({ adapter: {}, info: { programs: {}, cluster: "devnet", quoteDecimals: 6, quoteMint: { toBase58: () => "Mint" } }, error: null }) }));

import LeanDevelopers from "@/components/lean/app/pages/LeanDevelopers";

const show = () => render(<SWRConfig value={{ provider: () => new Map() }}><LeanDevelopers /></SWRConfig>);
beforeEach(() => { config.sha = { ...SHA }; });
afterEach(cleanup);

const LEAN = "https://github.com/dcccrypto/percolator-lean";
const row = (name: string) => screen.getAllByTestId("lean-dev-program").find((e) => e.getAttribute("data-name") === name)!;

describe("developers page", () => {
  it("each program has a readable name, one line about it, its id, an explorer link and its source", async () => {
    show(); await screen.findByText("id-of-opening_stake");
    expect(screen.getAllByTestId("lean-dev-program").map((e) => e.getAttribute("data-name"))).toEqual(NAMES);
    const titles = screen.getAllByTestId("lean-dev-program-title").map((e) => e.textContent);
    expect(titles).toEqual(["Engine", "Oracle", "Rewards", "Insurance", "Vault pricing", "Token price relay", "Launcher", "Leverage", "Creator's first-loss stake", "Token price feed", "Opening stake"]);
    for (const name of NAMES) {
      const r = within(row(name));
      expect(r.getByTestId("lean-dev-program-what").textContent!.length).toBeGreaterThan(20);
      expect(r.getByText(`id-of-${name}`)).toBeTruthy();
      expect(r.getByRole("link", { name: /explorer/i }).getAttribute("href")).toContain(`id-of-${name}`);
    }
  });
  it("source: the commit whose records hold the hash of the program that is deployed, not the revision the config names", async () => {
    show(); await screen.findByText("id-of-percolator");
    const src = (n: string) => within(row(n)).getByTestId("lean-dev-source").getAttribute("href");
    expect(src("percolator")).toBe(`${LEAN}/tree/0a696c46/Percolator/Core`);
    expect(src("insurance_module")).toBe(`${LEAN}/tree/0a696c46/Percolator/Insurance`);
    expect(src("reward_module")).toBe(`${LEAN}/tree/0a696c46/Percolator/Reward`);
    expect(src("propamm")).toBe(`${LEAN}/blob/0a696c46/Percolator/PropAmm.lean`);
    expect(src("launcher")).toBe(`${LEAN}/blob/9306a045/companions/Companions/Launcher.lean`);
    expect(src("buffer_tranche")).toBe(`${LEAN}/blob/196f6e99/companions/Companions/BufferTranche.lean`);
  });
  it("the engine's line says how it differs from Toly's, with the comparison", async () => {
    show(); await screen.findByText("id-of-percolator");
    const a = within(row("percolator")).getByTestId("lean-dev-changed");
    expect(a.textContent).toBe("Toly's engine with about 65 lines changed."); expect(a.getAttribute("href")).toBe(`${LEAN}/compare/78333d06...0a696c46`);
    expect(screen.getAllByTestId("lean-dev-changed")).toHaveLength(1);
  });
  it("a program whose hash has changed gets no source link and no claim about its lines", async () => {
    for (const n of NAMES) config.sha[n] = "0".repeat(64);
    show(); await screen.findByText("id-of-percolator");
    expect(screen.queryAllByTestId("lean-dev-source")).toEqual([]); expect(screen.queryByTestId("lean-dev-changed")).toBeNull();
    expect(screen.getAllByTestId("lean-dev-program")).toHaveLength(NAMES.length);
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
