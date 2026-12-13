// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import type { FileEntry, Listing } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

const DAY = Date.UTC(2026, 11, 3) / 1000;
const folder = (name: string, title: string | null = null, link = false): FileEntry => ({ name, folder: true, link, size: null, mtime: DAY, title });

const listings: Record<string, Listing> = {
  "/": { root: "/", path: "/", entries: [{ ...folder("data"), folder: false, link: true }, folder("user")] },
  "/data": { root: "/", path: "/data", entries: [] },
  "/user": { root: "/", path: "/user", entries: [folder("app"), folder("locked"), folder("docs")] },
  "/user/docs": {
    root: "/",
    path: "/user/docs",
    entries: [
      { name: "app.json", folder: false, link: false, size: 30, mtime: DAY, title: null },
      { name: "notes.txt", folder: false, link: false, size: 11, mtime: DAY, title: null },
      { name: "icon0.png", folder: false, link: false, size: 900, mtime: DAY, title: null },
      { name: "blob.bin", folder: false, link: false, size: 20, mtime: DAY, title: null },
      { name: "huge.log", folder: false, link: false, size: 2 * 1024 * 1024, mtime: DAY, title: null },
    ],
  },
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
let sizeRequests: string[];
let searched: string[];
const contents: Record<string, string> = {
  "/user/docs/app.json": '{"numberOfSplitFiles":1}',
  "/user/docs/notes.txt": "hello world",
  "/user/docs/blob.bin": "PK\u0000\u0003binary",
};

beforeEach(() => {
  requested = [];
  sizeRequests = [];
  searched = [];
  stubFetch((url) => {
    const path = new URL(url, "http://x").searchParams.get("path") ?? "/";
    if (url === "/api/drives") return reply({ drives: [] });
    if (url === "/api/games") return reply({ games: [] });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url.startsWith("/api/files/read")) {
      return path in contents ? new Response(contents[path], { status: 200 }) : reply({ error: "not found" }, 404);
    }
    if (url.startsWith("/api/files/info")) {
      sizeRequests.push(path);
      return path.startsWith("/user") ? reply({ size: 3 * 1024 ** 3 }) : reply({ error: "not on a game drive" }, 403);
    }
    if (url.startsWith("/api/files/search")) {
      searched.push(new URL(url, "http://x").searchParams.get("q")!);
      return reply({
        results: [
          { path: "/user/app/PPSA01111", drive: "Internal", folder: true, title: "Leftover Game" },
          { path: "/user/docs/notes.txt", drive: "USB 1", folder: false, title: null },
        ],
        more: true,
      });
    }
    if (url.startsWith("/api/files")) {
      requested.push(path);
      return listings[path] ? reply(listings[path]) : reply({ error: "not found" }, 404);
    }
  });
});

afterEach(() => {
  cleanup();
});

async function openFiles() {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Files" }));
  return screen.findByRole("region", { name: "Files" });
}

const column = (path: string) => screen.getByLabelText(path, { selector: ".column" });
const rows = (path: string) => within(column(path)).getAllByRole("listitem").map((li) => li.textContent);
const crumbs = () => within(screen.getByRole("navigation", { name: "Path" })).getAllByRole("button").map((b) => b.textContent);

test("starts with one column at the console root", async () => {
  await openFiles();
  expect(await screen.findByRole("button", { name: "user" })).toBeTruthy();
  expect(rows("/")).toEqual(["data", "user"]);
  expect(crumbs()).toEqual(["/"]);
  expect((screen.getByRole("button", { name: "Up" }) as HTMLButtonElement).disabled).toBe(true);
});

test("opening a folder adds a column, keeps the path highlighted, and shows game names and sizes", async () => {
  await openFiles();
  fireEvent.click(await screen.findByRole("button", { name: "user" }));
  fireEvent.click(await within(await screen.findByLabelText("/user", { selector: ".column" })).findByRole("button", { name: /app/ }));
  await screen.findByLabelText("/user/app", { selector: ".column" });
  expect(rows("/user/app")).toEqual(["PPSA01111Leftover Game", "notes.txt2.0 KB", "link.txt"]);
  expect(crumbs()).toEqual(["/", "user", "app"]);
  expect(within(column("/")).getByRole("button", { name: "user" }).getAttribute("aria-pressed")).toBe("true");
  expect(within(column("/user")).getByRole("button", { name: /app/ }).getAttribute("aria-pressed")).toBe("true");
  expect(await within(column("/user/app")).findByText("3 items · 3.0 GB")).toBeTruthy();
});

test("Up and the path both go back, dropping the columns after", async () => {
  await openFiles();
  fireEvent.click(await screen.findByRole("button", { name: "user" }));
  fireEvent.click(await within(await screen.findByLabelText("/user", { selector: ".column" })).findByRole("button", { name: /app/ }));
  await screen.findByLabelText("/user/app", { selector: ".column" });
  fireEvent.click(screen.getByRole("button", { name: "Up" }));
  expect(crumbs()).toEqual(["/", "user"]);
  fireEvent.click(screen.getByRole("button", { name: "/" }));
  expect(crumbs()).toEqual(["/"]);
  expect(screen.queryByLabelText("/user", { selector: ".column" })).toBeNull();
});

test("search filters the open folder by file or game name, and opening or leaving a folder clears it", async () => {
  await openFiles();
  fireEvent.click(await screen.findByRole("button", { name: "user" }));
  fireEvent.click(await within(await screen.findByLabelText("/user", { selector: ".column" })).findByRole("button", { name: /app/ }));
  await screen.findByLabelText("/user/app", { selector: ".column" });
  const box = () => screen.getByRole("searchbox", { name: "Search this folder" }) as HTMLInputElement;
  fireEvent.change(box(), { target: { value: "leftover" } });
  expect(rows("/user/app")).toEqual(["PPSA01111Leftover Game"]);
  expect(within(column("/user/app")).getByText("1 of 3 items · 3.0 GB")).toBeTruthy();
  expect(rows("/user")).toHaveLength(3);
  fireEvent.change(box(), { target: { value: " NOTES " } });
  expect(rows("/user/app")).toEqual(["notes.txt2.0 KB"]);
  fireEvent.change(box(), { target: { value: "zzz" } });
  expect(within(column("/user/app")).getByText("Nothing here matches the search.")).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(box().value).toBe("");
  expect(rows("/user/app")).toHaveLength(3);
  expect(crumbs()).toEqual(["/", "user", "app"]);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(crumbs()).toEqual(["/", "user"]);
  fireEvent.change(box(), { target: { value: "docs" } });
  expect(rows("/user")).toEqual(["docs"]);
  fireEvent.click(within(column("/user")).getByRole("button", { name: "docs" }));
  await screen.findByLabelText("/user/docs", { selector: ".column" });
  expect(box().value).toBe("");
  expect(rows("/user/docs")).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: "Up" }));
  expect(rows("/user")).toHaveLength(3);
});

test("Every drive searches on Enter, lists each result with its drive, and opens the folder it's in", async () => {
  await openFiles();
  fireEvent.click(await screen.findByRole("button", { name: "user" }));
  await screen.findByLabelText("/user", { selector: ".column" });
  fireEvent.click(screen.getByRole("button", { name: "Every drive" }));
  const box = screen.getByRole("searchbox", { name: "Search every drive" });
  fireEvent.change(box, { target: { value: " notes " } });
  expect(rows("/user")).toHaveLength(3);
  expect(searched).toEqual([]);
  fireEvent.keyDown(box, { key: "Enter" });
  expect(await within(await screen.findByLabelText("Every drive", { selector: ".column" })).findByText("First 2 found")).toBeTruthy();
  expect(searched).toEqual(["notes"]);
  expect(rows("Every drive")).toEqual(["PPSA01111Leftover GameInternal/user/app", "notes.txtUSB 1/user/docs"]);
  fireEvent.click(screen.getByRole("button", { name: /notes\.txt/ }));
  await screen.findByLabelText("/user/docs", { selector: ".column" });
  expect(crumbs()).toEqual(["/", "user", "docs"]);
  expect(screen.queryByLabelText("Every drive", { selector: ".column" })).toBeNull();
  expect(screen.getByRole("button", { name: "This folder" }).getAttribute("aria-pressed")).toBe("true");
});

test("arrow keys move between folders, Right opens and Left goes back", async () => {
  await openFiles();
  const data = await screen.findByRole("button", { name: "data" });
  data.focus();
  fireEvent.keyDown(data, { key: "ArrowDown" });
  const user = document.activeElement as HTMLButtonElement;
  expect(user.textContent).toBe("user");
  fireEvent.keyDown(user, { key: "ArrowUp" });
  expect(document.activeElement).toBe(data);
  fireEvent.keyDown(user, { key: "ArrowRight" });
  const app = await within(await screen.findByLabelText("/user", { selector: ".column" })).findByRole("button", { name: /app/ });
  fireEvent.keyDown(app, { key: "ArrowLeft" });
  expect(screen.queryByLabelText("/user", { selector: ".column" })).toBeNull();
});

test("folder sizes are only asked for on game drives, and other folders just show no size", async () => {
  await openFiles();
  fireEvent.click(await screen.findByRole("button", { name: "data" }));
  const data = await screen.findByLabelText("/data", { selector: ".column" });
  await vi.waitFor(() => expect(sizeRequests).toEqual(["/data"]));
  expect(within(data).getByText("0 items")).toBeTruthy();
});

test("a folder that cannot be opened shows an error and keeps the columns", async () => {
  await openFiles();
  fireEvent.click(await screen.findByRole("button", { name: "user" }));
  fireEvent.click(await within(await screen.findByLabelText("/user", { selector: ".column" })).findByRole("button", { name: /locked/ }));
  expect((await screen.findByRole("alert")).textContent).toBe("Could not open /user/locked: not found");
  expect(crumbs()).toEqual(["/", "user"]);
});

async function openDocs() {
  await openFiles();
  fireEvent.click(await screen.findByRole("button", { name: "user" }));
  fireEvent.click(await within(await screen.findByLabelText("/user", { selector: ".column" })).findByRole("button", { name: /docs/ }));
  return screen.findByLabelText("/user/docs", { selector: ".column" });
}

test("double-clicking a text file shows it, and JSON comes out pretty-printed", async () => {
  const docs = await openDocs();
  fireEvent.doubleClick(within(docs).getByRole("button", { name: /notes.txt/ }));
  const viewer = screen.getByRole("dialog", { name: "View notes.txt" });
  expect(await within(viewer).findByText("hello world")).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.doubleClick(within(docs).getByRole("button", { name: /app.json/ }));
  const json = await screen.findByText(/numberOfSplitFiles/);
  expect(json.textContent).toBe('{\n  "numberOfSplitFiles": 1\n}');
});

test("images show as images, and binary or huge files say why they aren't shown", async () => {
  const docs = await openDocs();
  fireEvent.doubleClick(within(docs).getByRole("button", { name: /icon0.png/ }));
  expect(screen.getByRole("img", { name: "icon0.png" }).getAttribute("src")).toBe("/api/files/read?path=%2Fuser%2Fdocs%2Ficon0.png");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  fireEvent.doubleClick(within(docs).getByRole("button", { name: /blob.bin/ }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/binary file/);
  fireEvent.click(screen.getByTestId("backdrop"));

  fireEvent.doubleClick(within(docs).getByRole("button", { name: /huge.log/ }));
  expect(screen.getByText(/Too big to show here \(2.0 MB\)/)).toBeTruthy();
});
