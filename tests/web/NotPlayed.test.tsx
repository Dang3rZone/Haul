// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { App } from "../../web/src/App";
import type { Drive, Game, Library } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

// Reclaim's Not played in the last month (#68): installs last played over 30 days ago, to uninstall.
const GB = 1024 ** 3;
const drive = (id: string, label: string, path: string, roots: string[]): Drive => ({ id, label, path, roots, total: 1000 * GB, free: 100 * GB });
const drives: Drive[] = [
  drive("internal", "Internal", "/user", ["/data", "/data/homebrew"]),
  drive("ext1", "M.2 SSD", "/mnt/ext1", ["/mnt/ext1", "/mnt/ext1/homebrew"]),
  drive("usb0", "USB 1", "/mnt/usb0", ["/mnt/usb0", "/mnt/usb0/homebrew"]),
];
const ago = (days: number) => new Date(Date.now() - days * 86400000).toISOString().replace("T", " ").replace("Z", "");
const installed = (d: string, name: string, titleId: string, extra: Partial<Game> = {}): Game => ({
  drive: d,
  kind: "installed",
  name,
  titleId,
  path: `${d === "internal" ? "" : "/mnt/" + d}/user/app/${titleId}`,
  icon: false,
  size: null,
  ...extra,
});
const games: Game[] = [
  installed("internal", "Small", "PPSA00002", { lastPlayed: ago(45) }),
  installed("ext1", "Big", "PPSA00001", { lastPlayed: ago(200), playTime: 14 * 3600 + 33 * 60 }),
  installed("ext1", "Lonely", "PPSA00005", { lastPlayed: ago(400) }),
  // Played lately, or no record (may be new): left out.
  installed("ext1", "Recent", "PPSA00003", { lastPlayed: ago(20) }),
  installed("internal", "New", "PPSA00004"),
  { drive: "usb0", kind: "package", name: "Big", titleId: "PPSA00001", path: "/mnt/usb0/big.pkg", icon: false, size: 50 * GB },
  // A DLC is no way back.
  { drive: "usb0", kind: "package", name: "Lonely DLC", titleId: "PPSA00005", path: "/mnt/usb0/lonely-dlc.pkg", icon: false, size: GB, dlc: true },
];
const sizes: Record<string, number> = { PPSA00001: 80 * GB, PPSA00002: 20 * GB, PPSA00005: 5 * GB, PPSA00003: 90 * GB, PPSA00004: 70 * GB };
const parked: Game[] = [{ drive: "library", kind: "package", name: "Small", titleId: "PPSA00002", path: "smb://pc/haul/small.pkg", icon: false, size: 15 * GB }];
const saved: Library = { host: "pc", share: "haul", user: "haul", password: true, error: null, total: 2000 * GB, free: 500 * GB };
let library: Library | null;
let posts: string[];
let gamesAsked: number;
let uninstallReply: Response | undefined;
let running: string | null;

beforeEach(() => {
  library = saved;
  posts = [];
  gamesAsked = 0;
  uninstallReply = undefined;
  running = null;
  window.history.replaceState(null, "", "/#view=reclaim");
  stubFetch((url, init) => {
    if (init?.method === "POST") {
      posts.push(url);
      if (url.startsWith("/api/uninstall")) return uninstallReply ?? reply({});
      return reply({ id: 1 }, 202);
    }
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") return gamesAsked++, reply({ games });
    if (url === "/api/library") return reply({ library });
    if (url === "/api/library/games") return reply({ games: parked });
    if (url === "/api/leftovers") return reply({ leftovers: [] });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url === "/api/running") return reply({ titleId: running, path: null, installed: !!running });
    if (url.startsWith("/api/size?")) return reply({ size: sizes[url.slice(-9)] ?? GB });
    if (url.startsWith("/api/loader")) return reply({ registered: false });
  });
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

const section = async () => {
  const title = await screen.findByText("Not played in the last month");
  return title.nextElementSibling as HTMLElement;
};
const rows = (list: HTMLElement) => Array.from(list.querySelectorAll(".copy")).map((r) => r.textContent);

test("lists installs not played in 30 days, biggest first, and counts them in the drive chips", async () => {
  render(<App />);
  const list = await section();
  await waitFor(() => expect(rows(list)).toEqual([
    "Big PPSA00001M.2 SSD › installed, last played 6 months ago, played 14h 33m80.0 GBPark .pkgUninstall",
    "Small PPSA00002Internal › installed, last played 45 days ago20.0 GBUninstall",
    "Lonely PPSA00005M.2 SSD › installed, last played 13 months ago5.0 GBUninstall",
  ]));
  expect(within(screen.getByLabelText("Drives")).getByRole("button", { name: /^M\.2 SSD/ }).textContent).toBe("M.2 SSD85.0 GB");
});

test("the confirm says where the .pkg to reinstall from is, or that there's none, then uninstalls and lists again", async () => {
  render(<App />);
  await section();
  fireEvent.click(await screen.findByRole("button", { name: "Uninstall Big" }));
  let dialog = screen.getByRole("dialog", { name: "Uninstall Big" });
  await waitFor(() => expect(dialog.textContent).toContain("Frees 80.0 GB. Saves stay. Reinstall it from Haul any time, from the .pkg on USB 1 › root."));
  expect(dialog.textContent).toContain("A loader may show the game again from its .pkg.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));

  fireEvent.click(screen.getByRole("button", { name: "Uninstall Small" }));
  dialog = screen.getByRole("dialog", { name: "Uninstall Small" });
  expect(dialog.textContent).toContain("Reinstall it from Haul any time, from the .pkg on Library.");
  expect(dialog.textContent).not.toContain("A loader");
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));

  fireEvent.click(screen.getByRole("button", { name: "Uninstall Lonely" }));
  dialog = screen.getByRole("dialog", { name: "Uninstall Lonely" });
  expect(dialog.textContent).toContain("Saves stay. Haul found no .pkg for this game, so you'd need to get it again to reinstall.");
  const before = gamesAsked;
  expect(posts).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Uninstall" }));
  await waitFor(() => expect(gamesAsked).toBeGreaterThan(before));
  expect(posts).toEqual(["/api/uninstall?id=PPSA00005"]);
});

test("Park .pkg shows only for a .pkg on a console drive while a library answers, and opens its Haul to panel", async () => {
  render(<App />);
  await section();
  const park = await screen.findByRole("button", { name: "Park Big's .pkg in the library" });
  expect(screen.queryByRole("button", { name: "Park Small's .pkg in the library" })).toBeNull();
  fireEvent.click(park);
  expect(screen.getByRole("dialog", { name: "Haul Big" }).textContent).toContain("Now in USB 1 › root");
  cleanup();

  library = null;
  render(<App />);
  await screen.findByRole("button", { name: "Uninstall Big" });
  expect(screen.queryByRole("button", { name: /^Park/ })).toBeNull();
});

test("a refused uninstall says why in its row", async () => {
  uninstallReply = reply({ error: "close the game first" }, 409);
  render(<App />);
  await section();
  fireEvent.click(await screen.findByRole("button", { name: "Uninstall Big" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Uninstall Big" })).getByRole("button", { name: "Uninstall" }));
  const row = (await screen.findByText("close the game first")).closest(".copy")!;
  expect(row.textContent).toContain("Big");
});

test("the running game shows Playing instead of Uninstall", async () => {
  running = "PPSA00001";
  render(<App />);
  const list = await section();
  await waitFor(() => expect(rows(list)[0]).toContain("Playing"));
  expect(screen.queryByRole("button", { name: "Uninstall Big" })).toBeNull();
});
