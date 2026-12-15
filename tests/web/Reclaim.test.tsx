// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { App } from "../../web/src/App";
import type { Drive, Game, Languages, Leftover, Task } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

const GB = 1024 ** 3;
const drive = (id: string, label: string, path: string, roots: string[]): Drive => ({ id, label, path, roots, total: 1000 * GB, free: 100 * GB });
const drives: Drive[] = [
  drive("internal", "Internal", "/user", ["/data", "/data/homebrew"]),
  drive("ext1", "M.2 SSD", "/mnt/ext1", ["/mnt/ext1", "/mnt/ext1/homebrew"]),
  drive("usb0", "USB 1", "/mnt/usb0", ["/mnt/usb0", "/mnt/usb0/homebrew"]),
];
const game = (d: string, kind: Game["kind"], name: string, titleId: string, path: string, size: number | null, extra: Partial<Game> = {}): Game => ({ drive: d, kind, name, titleId, path, icon: false, size, ...extra });
const games: Game[] = [
  // A .pkg the loader lists, next to a real install: the spare #47 is about.
  game("ext1", "installed", "Red Dead", "CUSA08519", "/mnt/ext1/user/app/CUSA08519", null),
  game("usb0", "package", "Red Dead", "CUSA08519", "/mnt/usb0/homebrew/rdr2.pkg", 80 * GB),
  game("usb0", "package", "Red Dead DLC", "CUSA08519", "/mnt/usb0/homebrew/rdr2-dlc.pkg", GB, { dlc: true }),
  // The loader mounted the .pkg, so only the image can go.
  game("usb0", "package", "Nine Sols", "PPSA25414", "/mnt/usb0/homebrew/nine.pkg", 12 * GB, { mounted: true }),
  game("internal", "image", "Nine Sols", "PPSA25414", "/data/homebrew/nine.exfat", 5 * GB),
  // Every copy is free: the newer one stays though it's smaller.
  game("internal", "folder", "Astro Bot", "PPSA01111", "/data/homebrew/PPSA01111", null, { version: "01.002.000" }),
  game("ext1", "package", "Astro Bot", "PPSA01111", "/mnt/ext1/homebrew/astro.pkg", 30 * GB, { version: "01.010.000" }),
  // Same version: the bigger one stays. No version counts as oldest.
  game("internal", "package", "Hollow", "PPSA02222", "/data/homebrew/hollow.pkg", 10 * GB, { version: "1.0" }),
  game("usb0", "package", "Hollow", "PPSA02222", "/mnt/usb0/homebrew/hollow.pkg", 20 * GB, { version: "01.00" }),
  game("usb0", "image", "Cocoon", "PPSA03333", "/mnt/usb0/homebrew/cocoon.exfat", 50 * GB),
  game("internal", "package", "Cocoon", "PPSA03333", "/data/homebrew/cocoon.pkg", GB, { version: "01.000.000" }),
  // Nothing free: an install and a mounted copy. Left out.
  game("internal", "installed", "Saros", "PPSA04444", "/user/app/PPSA04444", null),
  game("usb0", "image", "Saros", "PPSA04444", "/mnt/usb0/homebrew/saros.exfat", 60 * GB, { mounted: true }),
  // A single copy is no duplicate.
  game("usb0", "package", "Alone", "PPSA05555", "/mnt/usb0/homebrew/alone.pkg", 9 * GB),
];
let posts: string[];
let left: Leftover[];
let cleanReply: Response | undefined;
let extra: Game[];
let langs: Record<string, Languages>;
let asked: string[];
let tasks: Task[];

beforeEach(() => {
  posts = [];
  left = [];
  cleanReply = undefined;
  extra = [];
  langs = {};
  asked = [];
  tasks = [];
  window.history.replaceState(null, "", "/#view=reclaim");
  stubFetch((url, init) => {
    if (init?.method === "POST") {
      posts.push(url);
      if (url.startsWith("/api/leftovers/clean")) {
        if (cleanReply) return cleanReply;
        left = left.filter((l) => !url.endsWith(l.titleId));
        return reply({});
      }
      // Confirm's task deletes the shelf, and ends before the dock's next poll.
      if (url.startsWith("/api/files/languages/confirm")) tasks = [{ id: 1, from: "/data/.Plain.languages", to: null, kind: "delete", state: "done", done: 0, total: 0, error: null }];
      return reply({ id: 1 }, 202);
    }
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") return reply({ games: [...games, ...extra] });
    if (url === "/api/tasks") return reply({ tasks });
    if (url.startsWith("/api/files/languages?")) {
      const path = new URL(url, "http://haul").searchParams.get("path")!;
      asked.push(path);
      return langs[path];
    }
    if (url === "/api/leftovers") return reply({ leftovers: left });
    if (url.startsWith("/api/size")) return reply({ size: 40 * GB });
    if (url.startsWith("/api/loader")) return reply({ registered: false });
  });
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

const listed = () =>
  Array.from(document.querySelectorAll(".dupe")).map((d) => ({
    name: d.querySelector(".name")!.firstChild!.textContent!.trim(),
    copies: Array.from(d.querySelectorAll(".copy")).map((c) => `${c.querySelector(".place")!.textContent} | ${c.querySelector(".why, button")!.textContent}`),
  }));
const chips = () => within(screen.getByLabelText("Drives")).getAllByRole("button").map((b) => b.textContent);

test("Reclaim lists the duplicates that have a copy free to go, and why the others stay", async () => {
  render(<App />);
  await screen.findByText("Duplicates");
  await screen.findAllByText("40.0 GB");
  expect(listed()).toEqual([
    { name: "Red Dead", copies: ["M.2 SSD › installed | Installed", "USB 1 › homebrew | Delete"] },
    { name: "Nine Sols", copies: ["USB 1 › homebrew | Mounted", "Internal › homebrew | Delete"] },
    { name: "Astro Bot", copies: ["Internal › homebrew v01.002.000 | Delete", "M.2 SSD › homebrew v01.010.000 | Kept"] },
    { name: "Hollow", copies: ["Internal › homebrew v1.0 | Delete", "USB 1 › homebrew v01.00 | Kept"] },
    { name: "Cocoon", copies: ["USB 1 › homebrew | Delete", "Internal › homebrew v01.000.000 | Kept"] },
  ]);
  // How much can go per drive. The M.2 has nothing free, so it has no chip.
  expect(chips()).toEqual(["All185.0 GB", "Internal55.0 GB", "USB 1130.0 GB"]);
  expect(window.location.hash).toBe("#view=reclaim");
});

test("a drive chip shows only the titles with a copy free there, and L1 and R1 step through the chips", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /^USB 1/ }));
  expect(listed().map((t) => t.name)).toEqual(["Red Dead", "Cocoon"]);
  fireEvent.keyDown(window, { key: "F6", code: "Unidentified" });
  expect(screen.getByRole("button", { name: /^All/ }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyDown(window, { key: "F5", code: "Unidentified" });
  fireEvent.keyDown(window, { key: "F5", code: "Unidentified" });
  expect(screen.getByRole("button", { name: /^Internal/ }).getAttribute("aria-pressed")).toBe("true");
  expect(listed().map((t) => t.name)).toEqual(["Nine Sols", "Astro Bot", "Hollow"]);
});

test("Delete in Reclaim asks first, then queues the delete", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete Red Dead on USB 1 › homebrew" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete Red Dead" });
  expect(posts).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await screen.findByText("Duplicates");
  expect(posts).toEqual([`/api/files/delete?path=${encodeURIComponent("/mnt/usb0/homebrew/rdr2.pkg")}&uninstall=1`]);
});

test("Back leaves Reclaim for Games", async () => {
  render(<App />);
  await screen.findByText("Duplicates");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(await screen.findByRole("button", { name: "Sort by size" })).toBeTruthy();
});

const leftover = (titleId: string, name: string, drive: string, kind: Leftover["kind"], size: number): Leftover => ({ titleId, name, drive, kind, size });

test("Reclaim lists leftovers under the duplicates, counts them in the chips and deletes one in a press", async () => {
  left = [leftover("PPSA06666", "Stardew", "internal", "registration", 2 * GB), leftover("CUSA00038", "", "ext1", "folders", 0)];
  render(<App />);
  await screen.findByText("Leftovers");
  const rows = () => Array.from(document.querySelectorAll(".dupe")).pop()!.querySelectorAll(".copy");
  expect(Array.from(rows()).map((r) => r.textContent)).toEqual([
    "Stardew PPSA06666Tile of a deleted game2.0 GBDelete",
    "Unknown game CUSA00038Left by a deleted game0 BDelete",
  ]);
  // The M.2 has only an empty leftover, so it gets a chip now.
  await screen.findAllByText("40.0 GB");
  expect(chips()).toEqual(["All187.0 GB", "Internal57.0 GB", "M.2 SSD0 B", "USB 1130.0 GB"]);
  fireEvent.click(screen.getByRole("button", { name: "Delete what's left of Stardew" }));
  await waitFor(() => expect(rows().length).toBe(1));
  expect(posts).toEqual(["/api/leftovers/clean?id=PPSA06666"]);
});

test("a leftover Haul couldn't delete says why", async () => {
  left = [leftover("PPSA06666", "Stardew", "internal", "registration", 2 * GB)];
  cleanReply = reply({ error: "not a leftover" }, 409);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Delete what's left of Stardew" }));
  expect(await screen.findByText("not a leftover")).toBeTruthy();
});

const lang = (tag: string, name: string, size: number | null, extra: Partial<Languages["languages"][0]> = {}) => ({ tag, name, declared: true, size, default: false, ...extra });

test("Reclaim lists what removing languages frees, biggest first, counts it in the chips and opens the same dialog", async () => {
  extra = [
    // An app's few MB of locale files aren't worth suggesting.
    game("internal", "folder", "Small", "PPSA05555", "/data/Small", null, { packing: "plain" }),
    game("usb0", "folder", "Cyberpunk", "PPSA03331", "/mnt/usb0/Cyberpunk", null, { packing: "zstd" }),
    game("internal", "folder", "Plain", "PPSA07777", "/data/Plain", null, { packing: "plain" }),
    // Only the default and the console's language have files: nothing to remove.
    game("internal", "folder", "Kept", "PPSA08888", "/data/Kept", null, { packing: "plain" }),
    // Never asked: LZ4 languages can't be removed yet.
    game("internal", "folder", "Lz4", "PPSA09990", "/data/Lz4", null, { packing: "lz4" }),
    // Last here, first in Reclaim.
    game("internal", "folder", "Big", "PPSA06666", "/data/Big", null, { packing: "plain" }),
  ];
  langs = {
    "/mnt/usb0/Cyberpunk": {
      languages: [lang("en-US", "English", 5 * GB, { default: true }), lang("fr-FR", "French", 5 * GB), lang("de-DE", "German", 5 * GB), lang("ja-JP", "Japanese", 5 * GB), lang("it-IT", "Italian", 0)],
      packing: "zstd",
      console: "de-DE",
      shelf: null,
    },
    "/data/Plain": { languages: [lang("en-US", "English", GB, { default: true }), lang("fr-FR", "French", 0)], packing: "plain", console: "de-DE", shelf: { languages: ["fr-FR"], size: GB } },
    "/data/Big": { languages: [lang("en-US", "English", GB, { default: true }), lang("fr-FR", "French", 20 * GB)], packing: "plain", console: null, shelf: null },
    "/data/Small": { languages: [lang("en-US", "English", GB, { default: true }), lang("fr-FR", "French", 99 * 1024 * 1024)], packing: "plain", console: null, shelf: null },
    "/data/Kept": { languages: [lang("en-US", "English", GB, { default: true }), lang("de-DE", "German", GB)], packing: "plain", console: "de-DE", shelf: null },
  };
  render(<App />);
  await screen.findByText("Languages");
  await waitFor(() => expect(screen.queryByText(/^Checking/)).toBeNull());
  const rows = () => Array.from(document.querySelectorAll(".dupe")).pop()!.querySelectorAll(".copy");
  expect(Array.from(rows(), (r) => r.textContent)).toEqual([
    "Big PPSA06666Internal › data, 1 language to remove20.0 GBRemove languages…",
    "Cyberpunk PPSA03331USB 1 › root, 2 languages to remove10.0 GBRemove languages…",
    "Plain PPSA07777Internal › data, French removed. Start the game once, then Confirm.1.0 GBPut backConfirm",
  ]);
  expect(asked.sort()).toEqual(["/data/Big", "/data/Kept", "/data/Plain", "/data/Small", "/mnt/usb0/Cyberpunk"]);
  // Big's 20 GB and Plain's 1 GB on Internal, Cyberpunk's 10 GB on USB 1, once every size is in.
  await waitFor(() => expect(chips()).toEqual(["All225.0 GB", "Internal76.0 GB", "USB 1149.0 GB"]));

  fireEvent.click(screen.getByRole("button", { name: "Remove languages from Cyberpunk" }));
  const dialog = screen.getByRole("dialog", { name: "Remove languages: Cyberpunk" });
  expect(within(dialog).getByText(/^Frees/).textContent).toBe("Frees 10.0 GB once you confirm. Start the game once before you do. Needs about 30.0 GB free on this drive while it works.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Put back Plain's languages" }));
  expect(posts).toEqual([`/api/files/languages/remove?path=${encodeURIComponent("/mnt/usb0/Cyberpunk")}&remove=fr-FR%2Cja-JP`, `/api/files/languages/restore?path=${encodeURIComponent("/data/Plain")}`]);
});

test("Confirm in Reclaim asks for the game's languages again once its task ends", async () => {
  extra = [game("internal", "folder", "Plain", "PPSA07777", "/data/Plain", null, { packing: "plain" })];
  langs = { "/data/Plain": { languages: [lang("en-US", "English", GB, { default: true })], packing: "plain", console: null, shelf: { languages: ["fr-FR"], size: GB } } };
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Confirm Plain's removed languages" }));
  langs["/data/Plain"] = { ...langs["/data/Plain"], shelf: null };
  await waitFor(() => expect(asked).toEqual(["/data/Plain", "/data/Plain"]));
  await waitFor(() => expect(screen.queryByText("Languages")).toBeNull());
  expect(posts).toEqual([`/api/files/languages/confirm?path=${encodeURIComponent("/data/Plain")}`]);
});

test("a shelf whose game is gone is a leftover, deleted with Confirm", async () => {
  left = [{ titleId: "", name: "Gone", drive: "internal", kind: "languages", size: GB, path: "/data/Gone" }];
  render(<App />);
  await screen.findByText("Leftovers");
  expect(Array.from(Array.from(document.querySelectorAll(".dupe")).pop()!.querySelectorAll(".copy"), (r) => r.textContent)).toEqual([" Removed languages of a deleted game1.0 GBDelete"].map((t) => "Gone" + t));
  fireEvent.click(screen.getByRole("button", { name: "Delete what's left of Gone" }));
  await waitFor(() => expect(posts).toEqual([`/api/files/languages/confirm?path=${encodeURIComponent("/data/Gone")}`]));
});
