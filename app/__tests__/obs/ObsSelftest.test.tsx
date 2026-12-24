import { describe, it, expect, afterEach, vi } from "vitest";
import { render } from "@testing-library/react";
import { ObsSelftest } from "@/components/obs/ObsSelftest";

afterEach(() => { vi.unstubAllEnvs(); window.location.hash = ""; });

describe("ObsSelftest", () => {
  it("is inert without NEXT_PUBLIC_OBS_SELFTEST", () => {
    window.location.hash = "#obs-selftest-throw";
    expect(() => render(<ObsSelftest />)).not.toThrow();
  });
  it("is inert without the hash", () => {
    vi.stubEnv("NEXT_PUBLIC_OBS_SELFTEST", "1");
    expect(() => render(<ObsSelftest />)).not.toThrow();
  });
  it("throws with flag and hash", () => {
    vi.stubEnv("NEXT_PUBLIC_OBS_SELFTEST", "1");
    window.location.hash = "#obs-selftest-throw";
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<ObsSelftest />)).toThrow(/obs-selftest: injected client error/);
    spy.mockRestore();
  });
});
