/**
 * Council r2 finding 2: the price-unknown copy must not point at a control that is not on screen.
 * The top-bar Retry only renders when the RPC is degraded AND stalled; an oracle-only failure or a never-cranked
 * market has a healthy RPC, so no Retry exists. The copy says what happens automatically instead.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import "@testing-library/jest-dom";
import { deriveTicketState } from "@/lib/limits/ticket-state";
import { ConnectionBarView } from "@/components/layout/ConnectionBar";

const base: any = { waitingForPrice: true, priceAgeSecs: null, engineStale: false, direction: "long", sidePaused: { long: false, short: false } };

describe("price-unknown row", () => {
  it("is shown with a healthy RPC and the page has no Retry, so the copy names no control", () => {
    const s = deriveTicketState(base);
    expect(s.row).toBe("price-unknown");
    const { container } = render(<ConnectionBarView degraded={false} stalled onRetry={() => {}} />);
    expect(container.querySelector("button")).toBeNull();
    expect(screen.queryByTestId("connection-retry")).toBeNull();
    const body = s.status!.body;
    expect(body).not.toMatch(/retry|press|tap|click|refresh/i);
    expect(body).toMatch(/keeps checking by itself/);
    expect(body).toMatch(/Nothing was sent/);
  });
});
