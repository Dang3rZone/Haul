// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import type { FileEntry, Listing } from "../../web/src/api";

const DAY = Date.UTC(2026, 11, 3) / 1000;
const folder = (name: string, title: string | null = null, link = false): FileEntry => ({ name, folder: true, link, size: null, mtime: DAY, title });

const listings: Record<string, Listing> = {
  "/": { root: "/", path: "/", entries: [{ ...folder("data"), folder: false, link: true }, folder("user")] },
  "/data": { root: "/", path: "/data", entries: [] },
  "/user": { root: "/", path: "/user", entries: [folder("app")] },
  "/user/app": {
    root: "/",
    path: "/user/app",
    entries: [
      folder("PPSA01111", "Leftover Game"),
      { name: "notes.txt", folder: false, link: false, size: 2048, mtime: DAY, title: null },
      { name: "link.txt", folder: false, link: true, size: null, mtime: DAY, title: null },
    ],
  },
};
let requested: string[];

beforeEach(() => {
  requested = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url === "/api/drives") return reply({ drives: [] });
    if (url === "/api/games") return reply({ games: [] });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url.startsWith("/api/files")) {
      const path = new URL(url, "http://x").searchParams.get("path") ?? "/";
      requested.push(path);
      return listings[path] ? reply(listings[path]) : reply({ error: "not found" }, 404);
    }
    return reply({}, 404);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openFiles() {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Files" }));
  return screen.findByRole("region", { name: "Files" });
}

const rows = (files: HTMLElement) => within(files).getAllByRole("listitem").map((li) => li.textContent);
const crumbs = () => within(screen.getByRole("navigation", { name: "Path" })).getAllByRole("button").map((b) => b.textContent);

test("starts at the console root with folders you can open", async () => {
  const files = await openFiles();
  expect(await within(files).findByRole("button", { name: "user/" })).toBeTruthy();
  expect(rows(files)).toEqual(["datalink2026-12-03", "user/2026-12-03"]);
  expect(crumbs()).toEqual(["/"]);
  expect(requested).toEqual(["/"]);
});

test("opens folders, shows game names, sizes and links, and goes back from the path", async () => {
  const files = await openFiles();
  fireEvent.click(await within(files).findByRole("button", { name: "user/" }));
  fireEvent.click(await within(files).findByRole("button", { name: "app/" }));
  await within(files).findByText("Leftover Game");
  expect(rows(files)).toEqual(["PPSA01111/Leftover Game2026-12-03", "notes.txt2.0 KB2026-12-03", "link.txtlink2026-12-03"]);
  expect(crumbs()).toEqual(["/", "user", "app"]);
  expect(within(files).queryByRole("button", { name: /Move/ })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "user" }));
  expect(await within(files).findByRole("button", { name: "app/" })).toBeTruthy();
  expect(requested).toEqual(["/", "/user", "/user/app", "/user"]);
});

test("a folder that cannot be opened shows an error and keeps the current list", async () => {
  listings["/user"].entries.push(folder("locked"));
  const files = await openFiles();
  fireEvent.click(await within(files).findByRole("button", { name: "user/" }));
  fireEvent.click(await within(files).findByRole("button", { name: "locked/" }));
  expect((await within(files).findByRole("alert")).textContent).toBe("Could not open /user/locked: not found");
  expect(within(files).getByRole("button", { name: "app/" })).toBeTruthy();
});

test("a link can be opened by clicking it", async () => {
  const files = await openFiles();
  fireEvent.click(await within(files).findByRole("button", { name: "data" }));
  expect(await within(files).findByText("This folder is empty.")).toBeTruthy();
  expect(requested).toEqual(["/", "/data"]);
});
