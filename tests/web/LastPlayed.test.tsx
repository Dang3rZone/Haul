// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import type { Drive, Game } from "../../web/src/api";
import { playedAgo, playedFor } from "../../web/src/format";
import { reply, stubFetch } from "./stub";

const GB = 1024 ** 3;
const NOW = Date.parse("2026-12-13T12:00:00Z");
const drives: Drive[] = [{ id: "internal", label: "Internal", path: "/user", roots: ["/data", "/data/homebrew"], total: 800 * GB, free: 200 * GB }];
const game = (name: string, path: string, titleId: string, lastPlayed?: string, playTime?: number): Game => ({
  drive: "internal",
  kind: "package",
  name,
  titleId,
  path,
  icon: false,
  size: GB,
  ...(lastPlayed && { lastPlayed }),
  ...(playTime && { playTime }),
});
const games: Game[] = [
  game("Astro Bot", "/data/homebrew/astro.pkg", "PPSA01111", "2026-11-27 18:01:41.970", 52403),
  game("Nine Sols", "/data/homebrew/nine.pkg", "PPSA02222", "2026-12-13 10:41:39.971", 2700),
  game("Cocoon", "/data/homebrew/cocoon.pkg", "PPSA03333"),
  game("Astro Bot", "/data/homebrew/old/astro.pkg", "PPSA01111", "2026-11-27 18:01:41.970", 52403),
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  stubFetch((url) => {
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") return reply({ games });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url === "/api/leftovers") return reply({ leftovers: [] });
    if (url.startsWith("/api/loader")) return reply({ registered: false });
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

const names = () => Array.from(document.querySelectorAll(".games .name")).map((n) => n.textContent);

test("playedAgo counts whole days from the console's UTC time", () => {
  expect(playedAgo("2026-12-13 11:59:00.000", NOW)).toBe("Today");
  expect(playedAgo("2026-12-13 12:07:00.000", NOW)).toBe("Today");
  expect(playedAgo("2026-12-12 11:00:00.000", NOW)).toBe("Yesterday");
  expect(playedAgo("2026-11-27 18:01:41.970", NOW)).toBe("15 days ago");
  expect(playedAgo("2026-06-01 00:00:00.000", NOW)).toBe("6 months ago");
  expect(playedAgo("2023-12-01 00:00:00.000", NOW)).toBe("3 years ago");
});

test("cards say when the game was last played, and Sort by last played puts the longest unplayed first", async () => {
  render(<App />);
  expect((await screen.findAllByText("15 days ago")).length).toBe(2);
  expect(screen.getByText("Today")).toBeTruthy();
  expect(names()).toEqual(["Astro Bot", "Astro Bot", "Cocoon", "Nine Sols"]);
  fireEvent.click(screen.getByRole("button", { name: "Sort by last played" }));
  expect(names()).toEqual(["Astro Bot", "Astro Bot", "Nine Sols", "Cocoon"]);
  expect(window.location.hash).toBe("#drive=internal&sort=played");
  fireEvent.click(screen.getByRole("button", { name: "Sort by size" }));
  expect(screen.getByRole("button", { name: "Sort by last played" }).getAttribute("aria-pressed")).toBe("false");
  expect(window.location.hash).toBe("#drive=internal&sort=size");
});

test("playedFor gives minutes under an hour, then hours and minutes", () => {
  expect(playedFor(59)).toBe("0m");
  expect(playedFor(2700)).toBe("45m");
  expect(playedFor(52403)).toBe("14h 33m");
});

test("cards say how long the game was played, and Sort by time played puts the least played first", async () => {
  render(<App />);
  expect((await screen.findAllByText("14h 33m")).length).toBe(2);
  expect(screen.getByText("45m")).toBeTruthy();
  expect(screen.getAllByText("Time played")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Sort by time played" }));
  expect(names()).toEqual(["Nine Sols", "Astro Bot", "Astro Bot", "Cocoon"]);
  expect(window.location.hash).toBe("#drive=internal&sort=time");
});

test("Reclaim's duplicates say when the title was last played", async () => {
  window.history.replaceState(null, "", "/#view=reclaim");
  render(<App />);
  expect(await screen.findByText("Last played 15 days ago")).toBeTruthy();
});
