// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { App } from "../../web/src/App";
import type { Drive, Game } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

const GB = 1024 ** 3;
const drives: Drive[] = [
  { id: "internal", label: "Internal", path: "/user", roots: ["/data", "/data/homebrew"], total: 800 * GB, free: 200 * GB },
  { id: "usb0", label: "USB 1", path: "/mnt/usb0", roots: ["/mnt/usb0", "/mnt/usb0/homebrew"], total: 2000 * GB, free: 1500 * GB },
];
const game = (drive: string, kind: Game["kind"], name: string, path: string, size: number | null): Game => ({ drive, kind, name, titleId: null, path, icon: false, size });
const base: Game[] = [
  game("internal", "folder", "Saros", "/data/homebrew/PPSA07632", null),
  game("usb0", "package", "Nine Sols", "/mnt/usb0/homebrew/nine.pkg", 12 * GB),
  game("internal", "installed", "ACE COMBAT 8", "/user/app/PPSA24913", null),
  game("usb0", "payload", "haul.elf", "/mnt/usb0/haul.elf", 1024),
];
const sizes: Record<string, number> = { "/data/homebrew/PPSA07632": 40 * GB, "/user/app/PPSA24913": 90 * GB };
let games: Game[];
let posts: string[];

beforeEach(() => {
  games = base;
  posts = [];
  window.history.replaceState(null, "", "/#view=reclaim");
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

const rows = () => screen.getAllByRole("listitem").filter((li) => li.classList.contains("game"));

test("Reclaim shows each drive's use and the biggest games across drives, installed ones without buttons", async () => {
  render(<App />);
  await screen.findByText("Reclaim", { selector: "h1" });
  expect(Array.from(document.querySelectorAll(".usage li")).map((li) => li.textContent)).toEqual([
    "Internal600.0 GB used, 200.0 GB free of 800.0 GB",
    "USB 1500.0 GB used, 1.5 TB free of 2.0 TB",
  ]);
  await screen.findByText("90.0 GB");
  await screen.findByText("40.0 GB");
  expect(rows().map((li) => li.querySelector(".name")!.textContent)).toEqual(["ACE COMBAT 8", "Saros", "Nine Sols", "haul.elf"]);

  const installed = rows()[0];
  expect(within(installed).getByText("Installed", { selector: ".fixed" })).toBeTruthy();
  expect(within(installed).queryAllByRole("button")).toEqual([]);
  expect(within(rows()[1]).getByRole("button", { name: "Haul Saros" })).toBeTruthy();
  expect(window.location.hash).toBe("#view=reclaim");
});

test("Reclaim lists the 20 biggest", async () => {
  games = Array.from({ length: 25 }, (_, i) => game("usb0", "package", `Game ${i}`, `/mnt/usb0/g${i}.pkg`, i * GB));
  render(<App />);
  await screen.findByText("Game 24");
  expect(rows().length).toBe(20);
  expect(rows()[19].querySelector(".name")!.textContent).toBe("Game 5");
});

test("Delete in Reclaim asks first, then queues the delete", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete Nine Sols" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete Nine Sols" });
  expect(within(dialog).getByText(/This file \(12\.0 GB\) will be deleted/)).toBeTruthy();
  expect(posts).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await screen.findByRole("button", { name: "Delete Saros" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(posts).toEqual([`/api/files/delete?path=${encodeURIComponent("/mnt/usb0/homebrew/nine.pkg")}`]);
});

test("Back leaves Reclaim for Games", async () => {
  render(<App />);
  await screen.findByRole("button", { name: "Delete Nine Sols" });
  fireEvent.keyDown(window, { key: "Escape" });
  expect(await screen.findByRole("tab", { name: /Internal/ })).toBeTruthy();
  expect(window.location.hash).toBe("#drive=internal");
});
