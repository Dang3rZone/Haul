// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { App } from "../../web/src/App";
import type { Drive, Game } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

const GB = 1024 ** 3;
const drives: Drive[] = [{ id: "internal", label: "Internal", path: "/user", roots: ["/data", "/data/homebrew"], total: 800 * GB, free: 200 * GB }];
const game = (kind: Game["kind"], name: string, path: string, size: number | null): Game => ({ drive: "internal", kind, name, titleId: null, path, icon: false, size });
const games: Game[] = [
  game("folder", "Astro Bot", "/data/homebrew/PPSA01111", null),
  game("package", "Nine Sols", "/data/homebrew/nine.pkg", 12 * GB),
  game("installed", "ACE COMBAT 8", "/user/app/PPSA24913", null),
  game("folder", "Unreadable", "/data/homebrew/PPSA02222", null),
  game("payload", "haul.elf", "/data/haul.elf", 1024),
];
// The unreadable folder measures as null (unknown), so it goes last with anything still measuring.
const sizes: Record<string, number | null> = { "/data/homebrew/PPSA01111": 40 * GB, "/user/app/PPSA24913": 90 * GB, "/data/homebrew/PPSA02222": null };
let posts: string[];

beforeEach(() => {
  posts = [];
  stubFetch((url, init) => {
    if (init?.method === "POST") {
      posts.push(url);
      return reply({ id: 1 }, 202);
    }
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") return reply({ games });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url.startsWith("/api/size")) return reply({ size: sizes[new URL(url, "http://x").searchParams.get("path")!] });
    if (url.startsWith("/api/loader")) return reply({ registered: false });
  });
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

const names = () => Array.from(document.querySelectorAll(".games .name")).map((n) => n.textContent);

test("Sort by size puts the biggest first, unknown sizes last, and is kept in the hash", async () => {
  render(<App />);
  await screen.findByText("90.0 GB");
  await screen.findByText("40.0 GB");
  expect(names()).toEqual(["ACE COMBAT 8", "Astro Bot", "haul.elf", "Nine Sols", "Unreadable"]);
  fireEvent.click(screen.getByRole("button", { name: "Sort by size" }));
  expect(names()).toEqual(["ACE COMBAT 8", "Astro Bot", "Nine Sols", "haul.elf", "Unreadable"]);
  expect(window.location.hash).toBe("#drive=internal&sort=size");
});

test("icon only buttons show their name on hover, and the sort on says what it does", async () => {
  render(<App />);
  await screen.findByText("90.0 GB");
  const icons = Array.from(document.querySelectorAll(".toolbar button")).filter((b) => !b.textContent);
  expect(icons.map((b) => b.getAttribute("title"))).toEqual(["Sort by size", "Sort by last played", "Sort by time played", "Grid view", "List view"]);
  expect(icons.every((b) => b.getAttribute("title") === b.getAttribute("aria-label"))).toBe(true);
  const hint = () => document.querySelector(".sort-hint")?.textContent ?? null;
  expect(hint()).toBeNull();
  for (const [name, text] of [["Sort by size", "Biggest first"], ["Sort by last played", "Played longest ago first"], ["Sort by time played", "Least played first"]]) {
    fireEvent.click(screen.getByRole("button", { name }));
    expect(hint()).toBe(text);
  }
  fireEvent.click(screen.getByRole("button", { name: "Sort by time played" }));
  expect(hint()).toBeNull();
});

test("a saved sort comes back from the hash", async () => {
  window.history.replaceState(null, "", "/#drive=internal&sort=size");
  render(<App />);
  await screen.findByText("90.0 GB");
  expect(screen.getByRole("button", { name: "Sort by size" }).getAttribute("aria-pressed")).toBe("true");
  expect(names()[0]).toBe("ACE COMBAT 8");
});

test("Delete on a game asks first, then queues the delete", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete Nine Sols" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete Nine Sols" });
  expect(within(dialog).getByText(/This file \(12\.0 GB\) will be deleted/)).toBeTruthy();
  expect(posts).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await screen.findByRole("button", { name: "Delete Astro Bot" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(posts).toEqual([`/api/files/delete?path=${encodeURIComponent("/data/homebrew/nine.pkg")}&uninstall=1`]);
});

test("Delete says the tile goes with the last copy of a registered game, not with a spare copy", async () => {
  const titled = (g: Game, titleId: string): Game => ({ ...g, titleId });
  const copies = [
    titled(game("package", "Nine Sols", "/data/homebrew/nine.pkg", 12 * GB), "PPSA01234"),
    titled(game("folder", "Nine Sols", "/data/homebrew/PPSA01234", GB), "PPSA01234"),
    titled(game("folder", "Astro Bot", "/data/homebrew/PPSA01111", GB), "PPSA01111"),
  ];
  stubFetch((url) => {
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") return reply({ games: copies });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url.startsWith("/api/size")) return reply({ size: GB });
    if (url.startsWith("/api/loader")) return reply({ registered: true });
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete Astro Bot" }));
  let dialog = await screen.findByRole("dialog", { name: "Delete Astro Bot" });
  expect((await within(dialog).findByRole("note")).textContent).toBe("This is the last copy, so its home screen tile goes too. Saves stay.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));
  fireEvent.click(screen.getAllByRole("button", { name: "Delete Nine Sols" })[0]);
  dialog = await screen.findByRole("dialog", { name: "Delete Nine Sols" });
  expect((await within(dialog).findByRole("note")).textContent).toMatch(/^A loader registered this game/);
});

test("when a task on a game ends, its size and the drive's free space update without a reload", async () => {
  const task = { id: 1, from: "/data/homebrew/PPSA01111", to: null, kind: "remove languages", done: 0, total: 0, error: null };
  let polls = 0;
  stubFetch((url) => {
    // The task is running on the first poll and done on the next, which also frees 10 GB.
    const ended = polls > 1;
    if (url === "/api/drives") return reply({ drives: [{ ...drives[0], free: (ended ? 210 : 200) * GB }] });
    if (url === "/api/games") return reply({ games });
    if (url === "/api/tasks") return reply({ tasks: [{ ...task, state: ++polls > 1 ? "done" : "running" }] });
    if (url.startsWith("/api/size")) return reply({ size: url.includes("PPSA01111") ? (ended ? 30 : 40) * GB : sizes[new URL(url, "http://x").searchParams.get("path")!] });
    if (url.startsWith("/api/loader")) return reply({ registered: false });
  });
  render(<App />);
  await screen.findByText("40.0 GB");
  expect(screen.getByText("200.0 GB free of 800.0 GB")).toBeTruthy();
  await screen.findByText("30.0 GB", undefined, { timeout: 3000 });
  expect(screen.queryByText("40.0 GB")).toBeNull();
  expect(screen.getByText("210.0 GB free of 800.0 GB")).toBeTruthy();
});
