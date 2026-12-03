// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import type { Drive, Game } from "../../web/src/api";

const GB = 1024 ** 3;

const drives: Drive[] = [
  { id: "internal", label: "Internal", path: "/user", roots: ["/data", "/data/homebrew"], total: 800 * GB, free: 200 * GB },
  { id: "usb0", label: "USB 1", path: "/mnt/usb0", roots: ["/mnt/usb0", "/mnt/usb0/homebrew"], total: 1000 * GB, free: 1000 * GB },
];

const games: Game[] = [
  { drive: "internal", kind: "folder", name: "Saros", titleId: "PPSA07632", path: "/data/PPSA07632", icon: true, size: null },
  { drive: "internal", kind: "image", name: "Astro Bot.exfat", titleId: "PPSA05555", path: "/data/Astro Bot.exfat", icon: false, size: 2 * GB },
];

let sizeRequests: string[];

beforeEach(() => {
  sizeRequests = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const reply = (body: unknown) => new Response(JSON.stringify(body));
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") return reply({ games });
    if (url.startsWith("/api/size?")) {
      sizeRequests.push(new URLSearchParams(url.split("?")[1]).get("path")!);
      return reply({ size: 70 * GB });
    }
    return new Response("{}", { status: 404 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const rows = () => screen.getAllByRole("listitem").map((li) => li.textContent!.replace(/Move$/, ""));

test("shows a tab per drive with its free space, the first one selected", async () => {
  render(<App />);
  const tabs = await screen.findAllByRole("tab");
  expect(tabs.map((t) => t.textContent)).toEqual(["Internal200.0 GB free of 800.0 GB", "USB 11000.0 GB free of 1000.0 GB"]);
  expect(tabs[0].getAttribute("aria-selected")).toBe("true");
  expect((tabs[0].querySelector(".usage span") as HTMLElement).style.width).toBe("75%");
});

test("lists the selected drive's games by name, with icon and sizes loaded afterwards", async () => {
  render(<App />);
  await screen.findByText("Saros");
  expect(rows()).toEqual(["Astro Bot.exfatInternal › dataPPSA05555image2.0 GB", expect.stringMatching(/^SarosInternal › dataPPSA07632folder/)]);
  expect(await screen.findByText("70.0 GB")).toBeTruthy();
  expect(sizeRequests).toEqual(["/data/PPSA07632"]);
  const icon = within(screen.getAllByRole("listitem")[1]).getByRole("presentation") as HTMLImageElement;
  expect(icon.getAttribute("src")).toBe("/api/icon?path=%2Fdata%2FPPSA07632");
});

test("filters by name or title ID as you type", async () => {
  render(<App />);
  await screen.findByText("Saros");
  const filter = screen.getByRole("searchbox", { name: "Filter" });
  fireEvent.change(filter, { target: { value: "astro" } });
  expect(rows()).toEqual(["Astro Bot.exfatInternal › dataPPSA05555image2.0 GB"]);
  fireEvent.change(filter, { target: { value: "ppsa0763" } });
  expect(rows().map((r) => r!.slice(0, 5))).toEqual(["Saros"]);
  fireEvent.change(filter, { target: { value: "zelda" } });
  expect(screen.getByText("Nothing matches the filter.")).toBeTruthy();
});

test("switching tabs shows that drive's games", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("tab", { name: /USB 1/ }));
  expect(screen.queryAllByRole("listitem")).toEqual([]);
  expect(screen.getByText("No games on this drive.")).toBeTruthy();
});

test("shows an error when the console can't be reached", async () => {
  vi.stubGlobal("fetch", async () => new Response("", { status: 500 }));
  render(<App />);
  expect((await screen.findByRole("alert")).textContent).toBe("Could not load Haul: /api/drives: 500");
});
