/** The page behind the link in our mail. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import ConfirmPage from "@/app/waitlist/confirm/page";

const ID = "6b1f0f0e-7c55-4b1c-9f0e-2f6f0a4f9d11";
const fetchMock = vi.fn();
const press = () => act(async () => void fireEvent.click(screen.getByRole("button", { name: "Yes, tell me" })));
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  window.history.replaceState({}, "", `/waitlist/confirm#${ID}`);
});

it("does nothing until somebody presses, then sends the id and says it is done", async () => {
  render(<ConfirmPage />);
  expect(fetchMock).not.toHaveBeenCalled();
  fetchMock.mockResolvedValueOnce(new Response("{}", { status: 200 }));
  await press();
  expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ id: ID });
  expect(screen.getByRole("heading")).toHaveTextContent("Your address is confirmed");
  expect(screen.getByRole("status")).toHaveTextContent(/no date yet; an external audit comes first/);
});

it("a link without a proper id says so", () => {
  window.history.replaceState({}, "", "/waitlist/confirm");
  render(<ConfirmPage />);
  expect(screen.getByRole("heading")).toHaveTextContent("This link doesn't work");
});

it.each([
  [404, "This link doesn't work"],
  [503, "That didn't go through"],
])("answer %i reads %s", async (status, words) => {
  render(<ConfirmPage />);
  fetchMock.mockResolvedValueOnce(new Response("{}", { status }));
  await press();
  expect(screen.getByRole("heading")).toHaveTextContent(words);
});

it("no connection: can be pressed again", async () => {
  render(<ConfirmPage />);
  fetchMock.mockRejectedValueOnce(new TypeError("offline"));
  await press();
  expect(screen.getByRole("button", { name: "Yes, tell me" })).toBeEnabled();
});
