// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Fold } from "@/components/lean/addons/Fold";
afterEach(cleanup);

const row = (start: boolean) => <Fold start={start} summary="Vault" summaryClass="">body</Fold>;
const toggle = (d: HTMLDetailsElement, open: boolean) => { d.open = open; d.dispatchEvent(new Event("toggle")); };

it("opens when the wallet's own data arrives, and does not close by itself when that data is gone (a collect that empties the row)", () => {
  const r = render(row(false)), d = r.container.querySelector("details")!;
  expect(d.open).toBe(false);
  r.rerender(row(true)); expect(d.open).toBe(true);
  r.rerender(row(false)); expect(d.open).toBe(true);
});
it("a row the user closed stays closed over polls", () => {
  const r = render(row(true)), d = r.container.querySelector("details")!;
  toggle(d, false); r.rerender(row(true)); expect(d.open).toBe(false);
});
