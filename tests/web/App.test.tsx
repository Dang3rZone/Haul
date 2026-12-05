// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { App } from "../../web/src/App";
import type { Drive, Game } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

const GB = 1024 ** 3;

const drives: Drive[] = [
  { id: "internal", label: "Internal", path: "/user", roots: ["/data", "/data/homebrew", "/data/etaHEN/games"], total: 800 * GB, free: 200 * GB },
  { id: "usb0", label: "USB 1", path: "/mnt/usb0", roots: ["/mnt/usb0", "/mnt/usb0/homebrew", "/mnt/usb0/etaHEN/games"], total: 1000 * GB, free: 1000 * GB },
];

const games: Game[] = [
  { drive: "internal", kind: "folder", name: "Saros", titleId: "PPSA07632", path: "/data/PPSA07632", icon: true, size: null },
  { drive: "internal", kind: "image", name: "Astro Bot.exfat", titleId: "PPSA05555", path: "/data/Astro Bot.exfat", icon: false, size: 2 * GB },
];

let sizeRequests: string[];

beforeEach(() => {
  sizeRequests = [];
  stubFetch((url) => {
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") return reply({ games });
    if (url.startsWith("/api/size?")) {
      sizeRequests.push(new URLSearchParams(url.split("?")[1]).get("path")!);
      return reply({ size: 70 * GB });
    }
  });
});

afterEach(() => {
  cleanup();
});

/** Each game card as [name, place, title ID, size]. */
const cards = () =>
  screen.getAllByRole("listitem").map((li) =>
    [".name", ".place", ".title-id", ".size"].map((c) => li.querySelector(c)?.textContent),
  );

test("shows each drive in the sidebar with its free space, the first one selected", async () => {
  render(<App />);
  const tabs = await screen.findAllByRole("tab");
  expect(tabs.map((t) => t.textContent)).toEqual(["Internal200.0 GB free of 800.0 GB", "USB 11000.0 GB free of 1000.0 GB"]);
  expect(tabs[0].getAttribute("aria-selected")).toBe("true");
  expect((tabs[0].querySelector(".gauge span") as HTMLElement).style.width).toBe("75%");
});

test("shows the HAUL wordmark and the by Dang3rZone credit", async () => {
  render(<App />);
  await screen.findAllByRole("tab");
  expect(screen.getByRole("img", { name: "Haul" }).getAttribute("src")).toContain("wordmark");
  const credit = screen.getByRole("link", { name: "by Dang3rZone" });
  expect(credit.getAttribute("href")).toBe("https://github.com/Dang3rZone");
});

test("shows the selected drive's games as cards, with icon and sizes loaded afterwards", async () => {
  render(<App />);
  // The folder size arrives after the list, so wait for it instead of racing the "…" placeholder.
  expect(await screen.findByText("70.0 GB")).toBeTruthy();
  expect(cards()).toEqual([
    ["Astro Bot.exfat", "Internal › data", "PPSA05555", "2.0 GB"],
    ["Saros", "Internal › data", "PPSA07632", "70.0 GB"],
  ]);
  expect(sizeRequests).toEqual(["/data/PPSA07632"]);
  const icon = within(screen.getAllByRole("listitem")[1]).getByRole("presentation") as HTMLImageElement;
  expect(icon.getAttribute("src")).toBe("/api/icon?path=%2Fdata%2FPPSA07632");
  expect(within(screen.getAllByRole("listitem")[0]).getByText("AB")).toBeTruthy();
});

test("filters by name or title ID as you type", async () => {
  render(<App />);
  await screen.findByText("Saros");
  const filter = screen.getByRole("searchbox", { name: "Filter" });
  fireEvent.change(filter, { target: { value: "astro" } });
  expect(cards().map((c) => c[0])).toEqual(["Astro Bot.exfat"]);
  fireEvent.change(filter, { target: { value: "ppsa0763" } });
  expect(cards().map((c) => c[0])).toEqual(["Saros"]);
  fireEvent.change(filter, { target: { value: "zelda" } });
  expect(screen.getByText("Nothing matches the search.")).toBeTruthy();
});

test("the drive's folders narrow the list, with a count each", async () => {
  render(<App />);
  await screen.findByText("Saros");
  const folders = screen.getByLabelText("Folders");
  expect(within(folders).getAllByRole("button").map((b) => b.textContent)).toEqual(["Everything2", "data2", "homebrew0", "etaHEN/games0"]);
  fireEvent.click(within(folders).getByRole("button", { name: /homebrew/ }));
  expect(screen.getByText("No games here yet.")).toBeTruthy();
  fireEvent.click(within(folders).getByRole("button", { name: /data/ }));
  expect(cards()).toHaveLength(2);
});

test("kind chips combine with the folder and the search, and empty kinds stay hidden unless selected", async () => {
  render(<App />);
  await screen.findByText("Saros");
  const chips = () => within(screen.getByLabelText("Kinds")).getAllByRole("button").map((b) => b.textContent);
  expect(chips()).toEqual(["All2", "Folders1", "Images1"]);
  fireEvent.click(within(screen.getByLabelText("Kinds")).getByRole("button", { name: /Images/ }));
  expect(cards()).toHaveLength(1);
  expect(screen.getByText("Astro Bot.exfat")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox", { name: "Filter" }), { target: { value: "saros" } });
  expect(screen.getByText("Nothing matches the search.")).toBeTruthy();
  fireEvent.click(within(screen.getByLabelText("Folders")).getByRole("button", { name: /homebrew/ }));
  expect(chips()).toEqual(["All0", "Images0"]);
});

test("switching drives shows that drive's games", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("tab", { name: /USB 1/ }));
  expect(screen.queryAllByRole("listitem")).toEqual([]);
  expect(screen.getByText("No games here yet.")).toBeTruthy();
});

test("grid or list view is remembered", async () => {
  localStorage.removeItem("haul.layout");
  render(<App />);
  await screen.findByText("Saros");
  const list = () => screen.getByText("Saros").closest("ul")!;
  expect(list().className).toBe("games grid");
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  expect(list().className).toBe("games list");
  cleanup();
  render(<App />);
  await screen.findByText("Saros");
  expect(list().className).toBe("games list");
  localStorage.removeItem("haul.layout");
});

test("shows an error when the console can't be reached", async () => {
  stubFetch(() => new Response("", { status: 500 }));
  render(<App />);
  expect((await screen.findByRole("alert")).textContent).toBe("Could not load Haul: /api/drives: 500");
});

test("flags games whose title ID is listed more than once, with where the other copies are and their versions", async () => {
  const astro = { drive: "usb0", kind: "folder", name: "Astro Bot", titleId: "PPSA05555", path: "/mnt/usb0/homebrew/PPSA05555", icon: false, size: null, version: "01.002" } as const;
  const dlc = { drive: "usb0", kind: "package", name: "Astro Bot DLC", titleId: "PPSA05555", path: "/mnt/usb0/dlc.pkg", icon: false, size: 1, dlc: true } as const;
  stubFetch((url) => {
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") return reply({ games: [...games, astro, dlc] });
    if (url.startsWith("/api/size?")) return reply({ size: 70 * GB });
  });
  render(<App />);
  await screen.findByText("Saros");
  const also = (name: string) => screen.getByText(name).closest("li")!.querySelector(".also")?.textContent;
  expect(also("Astro Bot.exfat")).toBe("USB 1 › homebrew v01.002");
  expect(also("Saros")).toBeUndefined();
  fireEvent.click(screen.getAllByRole("tab")[1]);
  expect(also("Astro Bot")).toBe("Internal › data");
  expect(also("Astro Bot DLC")).toBeUndefined();
});
