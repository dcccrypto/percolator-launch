/** Review round 3 on #4051, F3: the wording when a read is unavailable. */
import { describe, it, expect } from "vitest";
import { NO_PRICES_LINE, NO_POSITION_READ_LINE } from "@/lib/engine/addons/views/quote";

describe("F3: the unavailable-read lines do not promise Close works", () => {
  it("both lines say Close is off too and what to do", () => {
    for (const l of [NO_PRICES_LINE, NO_POSITION_READ_LINE]) { expect(l).not.toMatch(/Close position still works/); expect(l).toMatch(/Close are off/); expect(l).toMatch(/wait/i); }
  });
});
