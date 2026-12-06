// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import type { Drive, FileEntry, Game, Listing } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

const GB = 1024 ** 3;
const drives: Drive[] = [
  { id: "internal", label: "Internal", path: "/user", roots: ["/data", "/data/homebrew"], total: 800 * GB, free: 200 * GB },
  { id: "usb0", label: "USB 1", path: "/mnt/usb0", roots: ["/mnt/usb0", "/mnt/usb0/homebrew"], total: 1000 * GB, free: 900 * GB },
];
const games: Game[] = [
  { drive: "usb0", kind: "image", name: "Astro Bot.exfat", titleId: "PPSA05555", path: "/mnt/usb0/Astro Bot.exfat", icon: false, size: GB },
  { drive: "usb0", kind: "image", name: "Saros.exfat", titleId: "PPSA07632", path: "/mnt/usb0/homebrew/Saros.exfat", icon: false, size: GB },
];
const folder = (name: string): FileEntry => ({ name, folder: true, link: false, size: null, mtime: 0, title: null });
const listings: Record<string, Listing> = {
  "/": { root: "/", path: "/", entries: [folder("user")] },
  "/user": { root: "/", path: "/user", entries: [folder("app")] },
  "/user/app": { root: "/", path: "/user/app", entries: [] },
};

beforeEach(() => {
  stubFetch((url) => {
    const path = new URL(url, "http://x").searchParams.get("path") ?? "/";
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") return reply({ games });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url.startsWith("/api/files/info")) return reply({ size: 0 });
    if (url.startsWith("/api/files")) return listings[path] ? reply(listings[path]) : reply({ error: "not found" }, 404);
  });
});

afterEach(() => {
  cleanup();
});

const hash = () => Object.fromEntries(new URLSearchParams(window.location.hash.slice(1)));
const crumbs = () => within(screen.getByRole("navigation", { name: "Path" })).getAllByRole("button").map((b) => b.textContent);

test("a refresh comes back to the same drive, folder, kind and search", async () => {
  window.history.replaceState(null, "", "/#drive=usb0&folder=%2Fmnt%2Fusb0&q=astro&kind=image");
  render(<App />);
  expect((await screen.findByRole("tab", { name: /USB 1/ })).getAttribute("aria-selected")).toBe("true");
  expect(within(screen.getByLabelText("Folders")).getByRole("button", { name: /root/ }).getAttribute("aria-pressed")).toBe("true");
  expect(within(screen.getByLabelText("Kinds")).getByRole("button", { name: /Images/ }).getAttribute("aria-pressed")).toBe("true");
  expect((screen.getByRole("searchbox", { name: "Filter" }) as HTMLInputElement).value).toBe("astro");
  expect(screen.getAllByRole("listitem").map((li) => li.querySelector(".name")!.textContent)).toEqual(["Astro Bot.exfat"]);
});

test("moving around the games updates the address", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("tab", { name: /USB 1/ }));
  fireEvent.click(within(screen.getByLabelText("Folders")).getByRole("button", { name: /homebrew/ }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Filter" }), { target: { value: "saros" } });
  fireEvent.click(within(screen.getByLabelText("Kinds")).getByRole("button", { name: /Images/ }));
  expect(hash()).toEqual({ drive: "usb0", folder: "/mnt/usb0/homebrew", q: "saros", kind: "image" });
});

test("a refresh in Files reopens every column on the way to the folder", async () => {
  window.history.replaceState(null, "", "/#view=files&path=%2Fuser%2Fapp");
  render(<App />);
  await screen.findByLabelText("/user/app", { selector: ".column" });
  expect(crumbs()).toEqual(["/", "user", "app"]);
  fireEvent.click(screen.getByRole("button", { name: "Up" }));
  expect(hash()).toEqual({ view: "files", path: "/user" });
  fireEvent.click(screen.getByRole("button", { name: "/" }));
  expect(hash()).toEqual({ view: "files" });
});

test("a remembered folder that is gone stops at the last one that still opens", async () => {
  window.history.replaceState(null, "", "/#view=files&path=%2Fuser%2Fgone%2Fdeeper");
  render(<App />);
  await screen.findByLabelText("/user", { selector: ".column" });
  expect(crumbs()).toEqual(["/", "user"]);
  await vi.waitFor(() => expect(hash()).toEqual({ view: "files", path: "/user" }));
});
