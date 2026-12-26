/** The server has no wallet context: the notice must not ask for one there (each answer of the server logged an error). */
import { afterEach, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { WalletAdapterAvailableContext } from "@/hooks/useWalletAdapterAvailable";
import { WrongNetwork } from "@/components/lean/shell/WrongNetwork";

afterEach(() => { vi.restoreAllMocks(); });
it("asks for no wallet on the server", () => {
  const e = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(renderToString(<WalletAdapterAvailableContext.Provider value={true}><WrongNetwork /></WalletAdapterAvailableContext.Provider>)).toBe("");
  expect(e).not.toHaveBeenCalled();
});
