// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import type { FileEntry, Listing, Pin } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

const entry = (name: string, folder: boolean): FileEntry => ({ name, folder, link: false, size: folder ? null : 2, mtime: 0, title: null, writable: true, downloadable: true });
const listings: Record<string, Listing> = {
  "/": { root: "/", path: "/", entries: [entry("data", true)] },
  "/data": { root: "/", path: "/data", writable: true, entries: [entry("notes.txt", false)] },
  "/mnt": { root: "/", path: "/mnt", entries: [entry("usb0", true)] },
  "/mnt/usb0": { root: "/", path: "/mnt/usb0", entries: [entry("games", true)] },
  "/mnt/usb0/games": { root: "/", path: "/mnt/usb0/games", writable: true, entries: [] },
};
const usb = { id: "usb0", label: "USB 1", path: "/mnt/usb0", roots: ["/mnt/usb0"], total: 1, free: 1 };
let pins: Pin[];
let posts: string[];
/** Holds the copy's answer into /mnt/usb0/done, as the console does while it measures. */
let gate: Promise<void>;

beforeEach(() => {
  pins = [
    { path: "/mnt/usb0/games", missing: false },
    { path: "/mnt/usb1/games", missing: true },
  ];
  posts = [];
  gate = Promise.resolve();
  stubFetch((url, init) => {
    const params = new URL(url, "http://x").searchParams;
    const path = params.get("path") ?? "/";
    if (init?.method === "POST") posts.push(url);
    if (url.startsWith("/api/pins/add")) return { pins: (pins = [...pins, { path, missing: false }]) };
    if (url.startsWith("/api/pins/remove")) return { pins: (pins = pins.filter((p) => p.path !== path)) };
    if (url === "/api/pins") return { pins };
    if (url.startsWith("/api/files/copy") && url.includes("usb0%2Fdone")) return gate.then(() => reply({ id: 1 }, 202));
    if (url.startsWith("/api/files/copy")) return params.get("name") ? reply({ id: 1 }, 202) : reply({ error: "exists", suggestion: "notes (2).txt" }, 409);
    if (url === "/api/drives") return { drives: [usb] };
    if (url === "/api/games") return { games: [] };
    if (url === "/api/tasks") return { tasks: [] };
    if (url.startsWith("/api/files/info")) return { size: 0 };
    if (url.startsWith("/api/files")) return listings[path] ? listings[path] : reply({ error: "not found" }, 404);
  });
});

afterEach(cleanup);

const bar = () => screen.getByRole("toolbar", { name: "File actions" });
const pinned = () => screen.queryByRole("toolbar", { name: "Pinned folders" });

async function copyNotes() {
  window.history.replaceState(null, "", "/#view=files&path=%2Fdata");
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /notes.txt/ }));
  expect(pinned()).toBeNull();
  fireEvent.click(within(bar()).getByRole("button", { name: "Copy" }));
  return within(await screen.findByRole("toolbar", { name: "Pinned folders" }));
}

test("Pin here pins the open folder, and Unpin here takes it off, in the sidebar too", async () => {
  window.history.replaceState(null, "", "/#view=files&path=%2Fdata");
  render(<App />);
  await screen.findByRole("button", { name: /notes.txt/ });
  fireEvent.click(await within(bar()).findByRole("button", { name: "Pin here" }));
  fireEvent.click(await within(bar()).findByRole("button", { name: "Unpin here" }));
  expect(sidebarPins().getAllByRole("button")).toHaveLength(3);
  await within(bar()).findByRole("button", { name: "Pin here" });
  expect(sidebarPins().getAllByRole("button")).toHaveLength(2);
  expect(posts).toEqual(["/api/pins/add?path=%2Fdata", "/api/pins/remove?path=%2Fdata"]);
});

test("while something is copied, one press pastes into a pinned folder, and a name clash asks for a new name there", async () => {
  const row = await copyNotes();
  fireEvent.click(row.getByRole("button", { name: "/mnt/usb0/games" }));
  const dialog = await screen.findByRole("dialog", { name: "notes.txt is already there" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Paste" }));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(posts).toEqual([
    "/api/files/copy?path=%2Fdata%2Fnotes.txt&dest=%2Fmnt%2Fusb0%2Fgames",
    "/api/files/copy?path=%2Fdata%2Fnotes.txt&dest=%2Fmnt%2Fusb0%2Fgames&name=notes+%282%29.txt",
  ]);
});

test("while a paste into a pin is measured, the pins take no second press", async () => {
  let release = () => {};
  gate = new Promise((r) => (release = r));
  pins.push({ path: "/mnt/usb0/done", missing: false });
  const row = await copyNotes();
  fireEvent.click(row.getByRole("button", { name: "/mnt/usb0/done" }));
  expect((row.getByRole("button", { name: "/mnt/usb0/games" }) as HTMLButtonElement).disabled).toBe(true);
  release();
  await vi.waitFor(() => expect((row.getByRole("button", { name: "/mnt/usb0/games" }) as HTMLButtonElement).disabled).toBe(false));
  expect(posts).toEqual(["/api/files/copy?path=%2Fdata%2Fnotes.txt&dest=%2Fmnt%2Fusb0%2Fdone"]);
});

test("a pinned folder that's gone shows as missing, can't take a paste, and can be unpinned", async () => {
  const row = await copyNotes();
  expect((row.getByRole("button", { name: "/mnt/usb1/games (missing)" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(row.getByRole("button", { name: "Unpin /mnt/usb1/games" }));
  await vi.waitFor(() => expect(row.queryByRole("button", { name: /usb1/ })).toBeNull());
  expect(posts).toEqual(["/api/pins/remove?path=%2Fmnt%2Fusb1%2Fgames"]);
});

const sidebarPins = () => within(screen.getByRole("group", { name: "Pinned" }));
/** The open Files columns, by name. */
const filesAt = (...names: string[]) =>
  vi.waitFor(() => expect(Array.from(document.querySelectorAll(".column-name"), (e) => e.textContent)).toEqual(names));

test("the sidebar lists pins by folder name with the drive under it, greys out a missing one, and opens Files there from Games", async () => {
  window.history.replaceState(null, "", "/");
  render(<App />);
  const [usb0, usb1] = Array.from((await screen.findByRole("group", { name: "Pinned" })).querySelectorAll("button"));
  expect([usb0.textContent, usb1.textContent]).toEqual(["gamesUSB 1", "games/mnt/usb1"]);
  expect([usb0.disabled, usb1.disabled]).toEqual([false, true]);
  fireEvent.click(usb0);
  await filesAt("/", "mnt", "usb0", "games");
  expect(usb0.getAttribute("aria-pressed")).toBe("true");
  expect(await screen.findByRole("toolbar", { name: "File actions" })).toBeTruthy();
});

test("a sidebar pin opens its folder from Files, keeps what's copied and clears the selection", async () => {
  await copyNotes();
  fireEvent.click(sidebarPins().getAllByRole("button")[0]);
  await filesAt("/", "mnt", "usb0", "games");
  expect(pinned()).not.toBeNull();
  expect((within(bar()).getByRole("button", { name: "Copy" }) as HTMLButtonElement).disabled).toBe(true);
});
