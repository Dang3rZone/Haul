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
  "/user": { root: "/", path: "/user", entries: [folder("app"), folder("locked")] },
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

beforeEach(() => {
  requested = [];
  sizeRequests = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const path = new URL(url, "http://x").searchParams.get("path") ?? "/";
    if (url === "/api/drives") return reply({ drives: [] });
    if (url === "/api/games") return reply({ games: [] });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url.startsWith("/api/files/size")) {
      sizeRequests.push(path);
      return path.startsWith("/user") ? reply({ size: 3 * 1024 ** 3 }) : reply({ error: "not on a game drive" }, 403);
    }
    if (url.startsWith("/api/files")) {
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
