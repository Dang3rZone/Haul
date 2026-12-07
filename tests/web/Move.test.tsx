// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import { DONE_VISIBLE_MS } from "../../web/src/Tasks";
import type { Drive, Game, Task } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

const GB = 1024 ** 3;

const drives: Drive[] = [
  { id: "internal", label: "Internal", path: "/user", roots: ["/data", "/data/homebrew", "/data/etaHEN/games"], total: 800 * GB, free: 200 * GB },
  { id: "usb0", label: "USB 1", path: "/mnt/usb0", roots: ["/mnt/usb0", "/mnt/usb0/homebrew", "/mnt/usb0/etaHEN/games"], total: 1000 * GB, free: 1 * GB },
];

let games: Game[];
let tasks: Task[];
let moveReply: { status: number; body: unknown };
let calls: string[];
let gameLoads: number;
let registered: boolean;
let sizeRequests: string[];
/** Holds a path's size answer, as the console does while it walks the folder. */
let sizeGates: Record<string, Promise<void>>;

beforeEach(() => {
  games = [{ drive: "internal", kind: "image", name: "Saros.exfat", titleId: "PPSA07632", path: "/data/Saros.exfat", icon: false, size: 512 * 1024 ** 2 }];
  tasks = [];
  moveReply = { status: 202, body: { id: 1 } };
  calls = [];
  gameLoads = 0;
  registered = false;
  sizeRequests = [];
  sizeGates = {};
  stubFetch((url, init) => {
    if (init?.method === "POST") calls.push(url);
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") {
      gameLoads++;
      return reply({ games });
    }
    if (url === "/api/tasks") return reply({ tasks });
    if (url.startsWith("/api/loader?")) return reply({ registered });
    if (url.startsWith("/api/size?")) {
      const path = new URLSearchParams(url.split("?")[1]).get("path")!;
      sizeRequests.push(path);
      return (sizeGates[path] ?? Promise.resolve()).then(() => reply({ size: 512 * 1024 ** 2 }));
    }
    if (url.startsWith("/api/move?")) return reply(moveReply.body, moveReply.status);
    if (url.startsWith("/api/tasks/cancel?")) return reply({});
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function openMove() {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Haul Saros.exfat" }));
  return screen.getByRole("dialog", { name: "Haul Saros.exfat" });
}

/** The drive folders, not This device's download. */
const destinations = (dialog: HTMLElement) =>
  (within(dialog).getAllByRole("button") as HTMLButtonElement[]).filter((b) => b.classList.contains("destination") && !b.form);

test("offers every drive folder except the current one, with the space left after the move", async () => {
  const dialog = await openMove();
  expect(destinations(dialog).map((b) => b.getAttribute("aria-label"))).toEqual([
    "Internal › homebrew instant, same drive",
    "Internal › etaHEN/games instant, same drive",
    "USB 1 › root 512.0 MB free after",
    "USB 1 › homebrew 512.0 MB free after",
    "USB 1 › etaHEN/games 512.0 MB free after",
  ]);
});

test("This device downloads the game as one file with a plain GET, a folder as a tar, and is hidden on the PS5", async () => {
  let dialog = await openMove();
  const download = within(dialog).getByRole("button", { name: "Download Saros.exfat" }) as HTMLButtonElement;
  expect(download.textContent).toBe("Saros.exfatDownload, 512.0 MB");
  expect([download.form!.method, new URL(download.form!.action).pathname]).toEqual(["get", "/api/files/download"]);
  expect(new FormData(download.form!).get("path")).toBe("/data/Saros.exfat");
  expect(download.form!.target).toBe("haul-download");
  cleanup();

  games = [{ drive: "internal", kind: "folder", name: "Saros", titleId: "PPSA07632", path: "/data/homebrew/PPSA07632", icon: false, size: null }];
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Haul Saros" }));
  dialog = screen.getByRole("dialog", { name: "Haul Saros" });
  const tar = within(dialog).getByRole("button", { name: "Download PPSA07632.tar" }) as HTMLButtonElement;
  expect(new FormData(tar.form!).get("path")).toBe("/data/homebrew/PPSA07632");
  cleanup();

  const ua = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
  Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (PlayStation; PlayStation 5/13.00) AppleWebKit/605.1.15", configurable: true });
  try {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Haul Saros" }));
    dialog = screen.getByRole("dialog", { name: "Haul Saros" });
    expect(within(dialog).queryByRole("region", { name: "This device" })).toBeNull();
    expect(within(dialog).getByRole("region", { name: "USB 1" })).toBeTruthy();
  } finally {
    if (ua) Object.defineProperty(window.navigator, "userAgent", ua);
    else delete (window.navigator as { userAgent?: string }).userAgent;
  }
});

test("This device is off while a task will change or delete the game, but not while a copy only reads it", async () => {
  tasks = [{ id: 3, kind: "copy", from: "/data/Saros.exfat", to: "/mnt/usb0/Saros.exfat", state: "running", done: 1, total: 2, error: null }];
  let dialog = await openMove();
  await within(dialog).findByText("Download, 512.0 MB");
  expect((within(dialog).getByRole("button", { name: "Download Saros.exfat" }) as HTMLButtonElement).disabled).toBe(false);
  cleanup();
  tasks = [{ id: 4, kind: "move", from: "/data/Saros.exfat", to: "/mnt/usb0/Saros.exfat", state: "running", done: 1, total: 2, error: null }];
  dialog = await openMove();
  await vi.waitFor(() => expect((within(dialog).getByRole("button", { name: "Download Saros.exfat" }) as HTMLButtonElement).disabled).toBe(true));
  expect(within(dialog).getByText("In use by a task")).toBeTruthy();
});

test("warns when a loader registered the game, and only then", async () => {
  const text = "A loader registered this game. Its tile may stop working until the loader registers it again.";
  registered = true;
  expect(await within(await openMove()).findByText(text)).toBeTruthy();
  cleanup();
  registered = false;
  const dialog = await openMove();
  await new Promise((r) => setTimeout(r, 20));
  expect(within(dialog).queryByText(text)).toBeNull();
});

test("disables other drives that are too small for a known size and says how much is missing", async () => {
  games[0].size = 2 * GB;
  const dialog = await openMove();
  expect(destinations(dialog).map((b) => b.disabled)).toEqual([false, false, true, true, true]);
  expect(destinations(dialog)[2].getAttribute("aria-label")).toBe("USB 1 › root needs 1.0 GB more");
});

test("the panel closes with Esc, a click outside it, or when you pick another drive", async () => {
  await openMove();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Haul Saros.exfat" }));
  fireEvent.click(screen.getByTestId("backdrop"));
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Haul Saros.exfat" }));
  fireEvent.click(screen.getByRole("tab", { name: /USB 1/ }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("moving queues the task, shows its progress and reloads the games when it finishes", async () => {
  const dialog = await openMove();
  tasks = [{ id: 1, from: "/data/Saros.exfat", to: "/mnt/usb0/Saros.exfat", state: "running", done: 256 * 1024 ** 2, total: 512 * 1024 ** 2, error: null }];
  fireEvent.click(within(dialog).getByRole("button", { name: /USB 1 › root/ }));
  expect(await screen.findByText("50%")).toBeTruthy();
  expect(calls).toEqual(["/api/move?path=%2Fdata%2FSaros.exfat&dest=%2Fmnt%2Fusb0"]);
  expect(screen.queryByRole("dialog")).toBeNull();

  tasks = [{ ...tasks[0], state: "done", done: tasks[0].total }];
  games = [{ ...games[0], drive: "usb0", path: "/mnt/usb0/Saros.exfat" }];
  await act(() => new Promise((r) => setTimeout(r, 1100)));
  expect(screen.getByText("Done")).toBeTruthy();
  expect(screen.getByText("No games here yet.")).toBeTruthy();
});

test("after a move only games whose size isn't known yet are measured", async () => {
  const folder = (id: string, path = `/data/${id}`): Game => ({ drive: "internal", kind: "folder", name: id, titleId: id, path, icon: false, size: null });
  games = [folder("PPSA01111"), folder("PPSA02222")];
  tasks = [{ id: 4, from: "/data/PPSA02222", to: "/data/homebrew/PPSA02222", state: "running", done: 1, total: 2, error: null }];
  render(<App />);
  await waitFor(() => expect(sizeRequests).toEqual(["/data/PPSA01111", "/data/PPSA02222"]));

  games = [folder("PPSA01111"), folder("PPSA02222", "/data/homebrew/PPSA02222")];
  tasks = [{ ...tasks[0], state: "done", done: 2 }];
  await act(() => new Promise((r) => setTimeout(r, 1100)));
  await waitFor(() => expect(sizeRequests).toHaveLength(3));
  await act(() => new Promise((r) => setTimeout(r, 50)));
  expect(sizeRequests).toEqual(["/data/PPSA01111", "/data/PPSA02222", "/data/homebrew/PPSA02222"]);
});

test("the panel measures a game whose size isn't known yet, ahead of the queue, before any destination can be picked", async () => {
  const folder = (id: string): Game => ({ drive: "internal", kind: "folder", name: id, titleId: id, path: `/data/${id}`, icon: false, size: null });
  games = [folder("PPSA01111"), folder("PPSA02222")];
  let release = () => {};
  let releaseQueue = () => {};
  sizeGates = { "/data/PPSA01111": new Promise((r) => (releaseQueue = r)), "/data/PPSA02222": new Promise((r) => (release = r)) };
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Haul PPSA02222" }));
  const dialog = screen.getByRole("dialog", { name: "Haul PPSA02222" });
  expect(within(dialog).getByRole("status").textContent).toBe("Measuring…");
  expect(destinations(dialog).every((b) => b.disabled)).toBe(true);
  await vi.waitFor(() => expect(sizeRequests).toEqual(["/data/PPSA01111", "/data/PPSA02222"]));

  release();
  const usb = await within(dialog).findByRole("button", { name: "USB 1 › root 512.0 MB free after" });
  expect((usb as HTMLButtonElement).disabled).toBe(false);
  expect(within(dialog).queryByRole("status")).toBeNull();
  const card = screen.getAllByRole("listitem").filter((li) => !dialog.contains(li))[1];
  expect(card.querySelector(".size")!.textContent).toContain("512.0 MB");
  // The queue then skips the game the panel measured.
  releaseQueue();
  await act(() => new Promise((r) => setTimeout(r, 50)));
  expect(sizeRequests).toEqual(["/data/PPSA01111", "/data/PPSA02222"]);
});

test("a name clash offers the suggested name to move under instead", async () => {
  moveReply = { status: 409, body: { error: "exists", suggestion: "Saros (2).exfat" } };
  const dialog = await openMove();
  fireEvent.click(within(dialog).getByRole("button", { name: /USB 1 › root/ }));
  const input = (await within(dialog).findByRole("textbox", { name: "New name" })) as HTMLInputElement;
  expect(input.value).toBe("Saros (2).exfat");
  expect(within(dialog).getByRole("alert").textContent).toBe("Saros.exfat already exists there.");
  moveReply = { status: 202, body: { id: 2 } };
  fireEvent.change(input, { target: { value: "Saros copy.exfat" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Haul as this name" }));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls[1]).toBe("/api/move?path=%2Fdata%2FSaros.exfat&dest=%2Fmnt%2Fusb0&name=Saros+copy.exfat");
});

test("a move that does not fit says how much space it needs", async () => {
  moveReply = { status: 507, body: { error: "not enough space", need: 3 * GB, free: GB } };
  const dialog = await openMove();
  fireEvent.click(within(dialog).getByRole("button", { name: /Internal › homebrew/ }));
  expect((await within(dialog).findByRole("alert")).textContent).toBe("Not enough space: needs 3.0 GB, 1.0 GB free.");
});

test("cancel asks the console to stop the move", async () => {
  const dialog = await openMove();
  tasks = [{ id: 1, from: "/data/Saros.exfat", to: "/mnt/usb0/Saros.exfat", state: "queued", done: 0, total: 1, error: null }];
  fireEvent.click(within(dialog).getByRole("button", { name: /USB 1 › root/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Cancel Saros.exfat" }));
  await vi.waitFor(() => expect(calls).toContain("/api/tasks/cancel?id=1"));
});

test("a running copy shows its speed and time left, smoothed between polls", async () => {
  const MB = 1024 ** 2;
  let now = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const poll = async (at: number, done: number, text: string) => {
    now = at;
    tasks = [{ ...tasks[0], done }];
    expect(await screen.findByText(text, {}, { timeout: 2500 })).toBeTruthy();
  };
  tasks = [{ id: 5, from: "/data/Saros.exfat", to: "/mnt/usb0/Saros.exfat", state: "running", done: 0, total: 20000 * MB, error: null }];
  render(<App />);
  expect(await screen.findByText("0%")).toBeTruthy();
  expect(document.querySelector(".task .speed")).toBeNull();
  await poll(2000, 10 * MB, "5.0 MB/s · 1 h 7 min left");
  await poll(3000, 310 * MB, "93.5 MB/s · 4 min left");
  await poll(4000, 19990 * MB, "5.8 GB/s · under a minute left");
  clock.mockRestore();
});

test("shows a move that was already running when the page loads", async () => {
  tasks = [{ id: 7, from: "/data/Saros.exfat", to: "/mnt/usb0/homebrew/Saros.exfat", state: "running", done: 1, total: 4, error: null }];
  render(<App />);
  expect(await screen.findByText("25%")).toBeTruthy();
  expect(screen.getByText("Saros.exfat → /mnt/usb0/homebrew")).toBeTruthy();
});

test("each game and the move dialog say which folder it is in now", async () => {
  const dialog = await openMove();
  expect(within(dialog).getByText("Now in Internal › data")).toBeTruthy();
  expect(screen.getAllByRole("listitem")[0].querySelector(".place")!.textContent).toBe("Internal › data");
});

test("a move that ends before the first progress check still reloads the games", async () => {
  const dialog = await openMove();
  tasks = [{ id: 3, from: "/data/Saros.exfat", to: "/data/homebrew/Saros.exfat", state: "done", done: 1, total: 1, error: null }];
  games = [{ ...games[0], path: "/data/homebrew/Saros.exfat" }];
  const before = gameLoads;
  fireEvent.click(within(dialog).getByRole("button", { name: /Internal › homebrew/ }));
  await vi.waitFor(() => expect(gameLoads).toBe(before + 1));
  expect(await screen.findByText("Internal › homebrew")).toBeTruthy();
});

test("finished moves leave the panel, failed ones stay until dismissed", async () => {
  tasks = [{ id: 9, from: "/data/Old.exfat", to: "/mnt/usb0/Old.exfat", state: "done", done: 1, total: 1, error: null }];
  const dialog = await openMove();
  expect(screen.queryByText("Old.exfat → /mnt/usb0")).toBeNull();

  tasks = [
    { id: 10, from: "/data/Saros.exfat", to: "/mnt/usb0/Saros.exfat", state: "done", done: 1, total: 1, error: null },
    { id: 11, from: "/data/Big.exfat", to: "/mnt/usb0/Big.exfat", state: "failed", done: 0, total: 1, error: "No space left on device" },
  ];
  fireEvent.click(within(dialog).getByRole("button", { name: /USB 1 › root/ }));
  expect(await screen.findByText("Saros.exfat → /mnt/usb0")).toBeTruthy();
  await act(() => new Promise((r) => setTimeout(r, DONE_VISIBLE_MS + 100)));
  expect(screen.queryByText("Saros.exfat → /mnt/usb0")).toBeNull();
  expect(screen.getByText("No space left on device")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss Big.exfat" }));
  expect(screen.queryByText("No space left on device")).toBeNull();
});
