// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import type { Drive, FileEntry, Game, Listing } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

const drive = (id: string, label: string, path: string): Drive => ({ id, label, path, roots: [path, `${path}/homebrew`], total: 100, free: 50 });
const drives = [drive("usb0", "USB 1", "/mnt/usb0"), drive("usb1", "USB 2", "/mnt/usb1")];
const games: Game[] = [{ drive: "usb0", kind: "image", name: "Saros.exfat", titleId: null, path: "/mnt/usb0/Saros.exfat", icon: false, size: 1 }];
const entry = (name: string, folder: boolean): FileEntry => ({ name, folder, link: false, size: folder ? null : 2, mtime: 0, title: null });
const listings: Record<string, Listing> = {
  "/": { root: "/", path: "/", entries: [entry("data", true)] },
  "/data": { root: "/", path: "/data", entries: [entry("notes.txt", false)] },
};
let leave: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  leave = vi.spyOn(window.history, "back").mockImplementation(() => {});
  stubFetch((url) => {
    const path = new URL(url, "http://x").searchParams.get("path") ?? "/";
    if (url === "/api/drives") return { drives };
    if (url === "/api/games") return { games };
    if (url === "/api/tasks") return { tasks: [] };
    if (url.startsWith("/api/files/read")) return new Response("hi");
    if (url.startsWith("/api/files/size")) return { size: 0 };
    if (url.startsWith("/api/files")) return listings[path] ? listings[path] : reply({ error: "not found" }, 404);
  });
});

afterEach(() => {
  cleanup();
  leave.mockRestore();
});

/** The browser's Back (L1, the phone gesture): shows the older entry's address (here no hash), then fires popstate. */
const browserBack = () => {
  window.history.replaceState(null, "", "/");
  fireEvent(window, new PopStateEvent("popstate"));
  return leave.mock.calls.length === 0;
};
/** O on the controller: Esc. Returns whether Haul took it, which keeps the browser from closing Haul. */
const escape = () => !fireEvent.keyDown(window, { key: "Escape" });
const hash = () => Object.fromEntries(new URLSearchParams(window.location.hash.slice(1)));
const crumbs = () => within(screen.getByRole("navigation", { name: "Path" })).getAllByRole("button").map((b) => b.textContent);
const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");

test.each([
  ["Esc (O)", escape],
  ["the browser's Back", browserBack],
])("%s closes the viewer, cancels a copy, goes up a column, returns to Games, and only then leaves", async (_, back) => {
  window.history.replaceState(null, "", "/#view=files&path=%2Fdata");
  render(<App />);
  const notes = await screen.findByRole("button", { name: /notes.txt/ });
  fireEvent.doubleClick(notes);
  expect(screen.getByRole("dialog", { name: "View notes.txt" })).toBeTruthy();

  expect(back()).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(hash()).toEqual({ view: "files", path: "/data" });

  fireEvent.click(notes);
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  expect(back()).toBe(true);
  expect(screen.queryByRole("button", { name: /^Cancel copying/ })).toBeNull();
  expect(crumbs()).toEqual(["/", "data"]);

  expect(back()).toBe(true);
  expect(crumbs()).toEqual(["/"]);
  expect(back()).toBe(true);
  expect(pressed("Games")).toBe("true");
  expect(back()).toBe(false);
});

test("Back closes the Haul to panel before leaving", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Haul Saros.exfat" }));
  expect(escape()).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(escape()).toBe(false);
});

test("L1 and R1 switch drives in Games, a keyboard's F5 doesn't", async () => {
  render(<App />);
  const tab = async (name: RegExp) => (await screen.findByRole("tab", { name })).getAttribute("aria-selected");
  expect(await tab(/USB 1/)).toBe("true");
  expect(fireEvent.keyDown(window, { key: "F6", code: "Unidentified" })).toBe(false);
  expect(await tab(/USB 2/)).toBe("true");
  fireEvent.keyDown(window, { key: "F5", code: "Unidentified" });
  expect(await tab(/USB 1/)).toBe("true");
  expect(fireEvent.keyDown(window, { key: "F5", code: "F5" })).toBe(true);
  expect(await tab(/USB 1/)).toBe("true");
});
