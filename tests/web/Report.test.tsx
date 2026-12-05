// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import { reply, stubFetch } from "./stub";

const REPORT = "Haul 0.3.0\nFirmware: 13.00\nLoader: answering\n";

beforeEach(() => {
  stubFetch((url) => {
    if (url === "/api/drives") return reply({ drives: [] });
    if (url === "/api/games") return reply({ games: [] });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url === "/api/diagnostics") return new Response(REPORT);
  });
});

afterEach(() => {
  cleanup();
});

test("Report a bug shows the diagnostics, copies them and links to a new issue", async () => {
  document.execCommand = vi.fn(() => true);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Report a bug" }));
  const box = (await screen.findByDisplayValue(/Firmware: 13.00/)) as HTMLTextAreaElement;
  expect(box.value).toBe(REPORT);
  expect(box.readOnly).toBe(true);
  expect(screen.getByRole("link", { name: "github.com/Dang3rZone/Haul" }).getAttribute("href")).toBe("https://github.com/Dang3rZone/Haul/issues/new?template=bug_report.yml");
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  expect([box.selectionStart, box.selectionEnd]).toEqual([0, REPORT.length]);
  expect(document.execCommand).toHaveBeenCalledWith("copy");
  expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});
