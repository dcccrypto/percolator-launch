/** Header and list links read the page behind them ahead only when a person turns to one of them. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const seen: unknown[] = [];
vi.mock("next/link", () => ({ default: ({ prefetch, ...p }: { prefetch?: unknown }) => { seen.push(prefetch); return <a {...p} />; } }));
import { Link } from "@/components/lean/kit/link";
beforeEach(() => { seen.length = 0; vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });
const now = () => seen.at(-1);

it("asks for nothing by itself, and after a mouse that rests, a focus or a press", () => {
  render(<Link href="/x">x</Link>); const a = screen.getByText("x");
  expect(now()).toBe(false);
  fireEvent.mouseEnter(a); act(() => { vi.advanceTimersByTime(40); }); fireEvent.mouseLeave(a); act(() => { vi.advanceTimersByTime(500); });
  expect(now()).toBe(false); // only passed over
  fireEvent.mouseEnter(a); act(() => { vi.advanceTimersByTime(100); });
  expect(now()).toBe(null);
});
it.each(["focus", "touchStart", "pointerDown"] as const)("%s asks at once", (ev) => {
  render(<Link href="/x">x</Link>); fireEvent[ev](screen.getByText("x"));
  expect(now()).toBe(null);
});
it("a link that says itself what it wants keeps that", () => {
  render(<Link href="/x" prefetch={true}>x</Link>);
  expect(now()).toBe(true);
});
