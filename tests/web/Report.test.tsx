// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import { reply, stubFetch } from "./stub";

const REPORT = "Haul 0.3.0\nFirmware: 13.00\nLoader: answering\n";
const HAUL_LOG = "2026-12-08 10:00:00 Haul started\n2026-12-08 10:00:05 move a -> b: done\n2026-12-08 10:01:00 refused c: exists\n";
const CONSOLE_LOG = "2026-12-08 10:00:05 SceShell: Launch failed\n2026-12-08 10:00:30 console lines may be missing here\n2026-12-08 10:00:40 mount PPSA07632 failed\n";
let fetched: string[];

beforeEach(() => {
  fetched = [];
  stubFetch((url) => {
    fetched.push(url);
    if (url === "/api/log") return new Response(HAUL_LOG);
    if (url === "/api/klog") return new Response(CONSOLE_LOG);
    if (url === "/api/drives") return reply({ drives: [{ id: "internal", label: "Internal", path: "/user", roots: ["/data"], total: 2, free: 1 }] });
    if (url === "/api/games")
      return reply({
        games: [
          { drive: "internal", kind: "image", name: "Saros", titleId: "PPSA07632", path: "/data/Saros.exfat", icon: false, size: 1 },
          { drive: "internal", kind: "payload", name: "haul.elf", titleId: null, path: "/data/haul.elf", icon: false, size: 1 },
        ],
      });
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

test("Log merges Haul's log and the console's by time, searches them and is never copied into the report", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Report a bug" }));
  await screen.findByDisplayValue(/Firmware: 13.00/);
  expect(fetched).not.toContain("/api/klog");
  fireEvent.click(screen.getByRole("button", { name: "Log" }));
  expect(screen.getByRole("button", { name: "Log" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText(/Console lines are stamped when Haul sees them, up to 20 s late/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
  const log = screen.getByRole("textbox", { name: "Log" }) as HTMLTextAreaElement;
  await waitFor(() => expect(log.value).not.toBe("Loading…"));
  expect(log.value.split("\n")).toEqual([
    "2026-12-08 10:00:00 haul    Haul started",
    "2026-12-08 10:00:05 console SceShell: Launch failed",
    "2026-12-08 10:00:05 haul    move a -> b: done",
    "2026-12-08 10:00:30 console console lines may be missing here",
    "2026-12-08 10:00:40 console mount PPSA07632 failed",
    "2026-12-08 10:01:00 haul    refused c: exists",
  ]);
  fireEvent.change(screen.getByRole("searchbox", { name: "Search the log" }), { target: { value: "LAUNCH" } });
  expect(log.value).toBe("2026-12-08 10:00:05 console SceShell: Launch failed");
  fireEvent.click(screen.getByRole("button", { name: "Report" }));
  expect((screen.getByRole("textbox", { name: "Diagnostics" }) as HTMLTextAreaElement).value).toBe(REPORT);
});

test("Console log in Haul to opens the Log searched for the game's title ID, or a payload's file name", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Haul Saros" }));
  fireEvent.click(screen.getByRole("button", { name: "Console log" }));
  expect(screen.queryByRole("dialog", { name: "Haul Saros" })).toBeNull();
  expect((screen.getByRole("searchbox", { name: "Search the log" }) as HTMLInputElement).value).toBe("PPSA07632");
  const log = screen.getByRole("textbox", { name: "Log" }) as HTMLTextAreaElement;
  await waitFor(() => expect(log.value).toBe("2026-12-08 10:00:40 console mount PPSA07632 failed"));
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Haul haul.elf" }));
  fireEvent.click(screen.getByRole("button", { name: "Console log" }));
  expect((screen.getByRole("searchbox", { name: "Search the log" }) as HTMLInputElement).value).toBe("haul.elf");
});
