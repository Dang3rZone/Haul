// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import { Files } from "../../web/src/Files";
import type { FileEntry, Language, Listing, Packing } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

const GB = 1024 ** 3;
const entry = (name: string, folder: boolean, writable: boolean, size: number | null = null): FileEntry => ({ name, folder, link: false, size, mtime: 0, title: null, writable, downloadable: writable || !folder });
const listings: Record<string, Listing> = {
  "/": { root: "/", path: "/", writable: false, entries: [entry("data", true, false), entry("system", true, false)] },
  "/data": { root: "/", path: "/data", writable: true, entries: [entry("Game", true, true), entry("notes.txt", false, true, 2048)] },
  "/data/Game": { root: "/", path: "/data/Game", writable: true, entries: [] },
  "/system": { root: "/", path: "/system", writable: false, entries: [entry("thing.bin", false, false, 10)] },
};
let posts: string[];
let postHeaders: unknown[];
let tasks: unknown[];
let requested: string[];
let registered: string[];
let uploads: { url: string; body: string }[];
/** While set, the upload's POST waits for it, like a big file still being sent. */
let sending: Promise<void> | null;
let aborted: number;
let languages: Language[];
let packing: Packing;
let shelf: { languages: string[]; size: number } | null;

beforeEach(() => {
  languages = [];
  packing = "plain";
  shelf = null;
  posts = [];
  postHeaders = [];
  requested = [];
  registered = [];
  tasks = [];
  uploads = [];
  sending = null;
  aborted = 0;
  stubFetch(async (url, init) => {
    const params = new URL(url, "http://x").searchParams;
    const path = params.get("path") ?? "/";
    if (url.startsWith("/api/files/upload?")) {
      if (init?.method === "POST") {
        uploads.push({ url, body: await (init.body as Blob).text() });
        await new Promise((done, fail) => {
          (sending ?? Promise.resolve()).then(done);
          init.signal?.addEventListener("abort", () => {
            aborted++;
            fail(new DOMException("aborted", "AbortError"));
          });
        });
        return reply({ path: `${path}/${params.get("name")}` }, 201);
      }
      if (params.get("name") === "notes.txt" && !params.get("replace")) return reply({ error: "exists", suggestion: "notes (2).txt" }, 409);
      if (params.get("name") === "busy.bin") return reply({ error: "wait for the running task" }, 409);
      return reply({});
    }
    if (init?.method === "POST") {
      posts.push(url);
      postHeaders.push(init.headers);
      if (/^\/api\/files\/(copy|move)/.test(url) && path === "/data/Game" && !params.get("name")) return reply({ error: "exists", suggestion: "Game (2)" }, 409);
      if (url.startsWith("/api/files/languages/remove") && params.get("remove") === "ko-KR") return reply({ error: "not enough space", need: 2 * GB, free: GB }, 507);
      return reply(url.startsWith("/api/files/mkdir") ? { path: "/data/Backups" } : { id: 1 }, url.includes("mkdir") ? 201 : 202);
    }
    if (url === "/api/drives") return reply({ drives: [] });
    if (url === "/api/games") return reply({ games: [] });
    if (url === "/api/tasks") return reply({ tasks });
    if (url.startsWith("/api/loader")) return reply({ registered: registered.includes(path) });
    if (url.startsWith("/api/files/info"))
      return reply(
        path === "/data/Saros.exfat"
          ? { size: GB, files: 1, game: { titleId: "PPSA07632", name: "Saros.exfat", version: null } }
          : { size: 3 * GB, files: 1234, game: path === "/data/Game" ? { titleId: "PPSA05555", name: "Astro Bot", version: "01.002.000" } : null },
      );
    if (url.startsWith("/api/files/languages")) return reply({ languages, packing, console: "de-DE", shelf });
    if (url.startsWith("/api/files/read")) return new Response("hi");
    if (url.startsWith("/api/files")) {
      requested.push(path);
      return listings[path] ? reply(listings[path]) : reply({ error: "not found" }, 404);
    }
  });
});

afterEach(() => {
  cleanup();
});

const bar = () => screen.getByRole("toolbar", { name: "File actions" });
const action = (name: RegExp | string) => within(bar()).getByRole("button", { name }) as HTMLButtonElement;
const column = (path: string) => screen.findByLabelText(path, { selector: ".column" });

async function openData() {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Files" }));
  fireEvent.click(await screen.findByRole("button", { name: "data" }));
  return column("/data");
}

test("nothing can be changed outside game drives", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Files" }));
  fireEvent.click(await screen.findByRole("button", { name: "system" }));
  fireEvent.click(within(await column("/system")).getByRole("button", { name: /thing.bin/ }));
  fireEvent.keyDown(window, { key: "Escape" });
  expect([action("New folder"), action("Rename"), action("Cut"), action("Delete")].map((b) => b.disabled)).toEqual([true, true, true, true]);
  expect(action("Copy").disabled).toBe(false);
});

test("new folder goes into the open folder", async () => {
  await openData();
  fireEvent.click(action("New folder"));
  const dialog = screen.getByRole("dialog", { name: "New folder" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), { target: { value: "Backups" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(posts).toEqual(["/api/files/mkdir?path=%2Fdata&name=Backups"]);
  expect(postHeaders).toEqual([{ "X-Haul": "1" }]);
  expect(requested.slice(-2)).toEqual(["/", "/data"]);
});

test("rename starts from the current name", async () => {
  const data = await openData();
  fireEvent.click(within(data).getByRole("button", { name: /notes.txt/ }));
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.click(action("Rename"));
  const dialog = screen.getByRole("dialog", { name: "Rename notes.txt" });
  const input = within(dialog).getByRole("textbox") as HTMLInputElement;
  expect(input.value).toBe("notes.txt");
  fireEvent.change(input, { target: { value: "readme.txt" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  await vi.waitFor(() => expect(posts).toEqual(["/api/files/rename?path=%2Fdata%2Fnotes.txt&name=readme.txt"]));
});

test("delete asks first, names what goes, and only deletes after the second click", async () => {
  const data = await openData();
  fireEvent.click(within(data).getByRole("button", { name: /Game/ }));
  await column("/data/Game");
  await screen.findByText("0 items · 3.0 GB");
  fireEvent.click(action("Delete"));
  const dialog = screen.getByRole("dialog", { name: "Delete Game" });
  expect(within(dialog).getByText(/This folder and everything inside it \(3.0 GB\) will be deleted for good/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));
  expect(posts).toEqual([]);

  fireEvent.click(action("Delete"));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Delete Game" })).getByRole("button", { name: "Delete" }));
  await vi.waitFor(() => expect(posts).toEqual(["/api/files/delete?path=%2Fdata%2FGame"]));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

const LOADER = "A loader registered this game. Its tile may stop working until the loader registers it again.";

test("deleting or cutting something a loader registered warns about its tile, a copy doesn't", async () => {
  registered = ["/data/Game"];
  const data = await openData();
  fireEvent.click(within(data).getByRole("button", { name: /Game/ }));
  await column("/data/Game");
  fireEvent.click(action("Delete"));
  expect(await within(screen.getByRole("dialog", { name: "Delete Game" })).findByText(LOADER)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
  fireEvent.click(action("Copy"));
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByText(LOADER)).toBeNull();
  fireEvent.click(action("Cut"));
  expect(await screen.findByText(LOADER)).toBeTruthy();
});

test("nothing registered, no warning", async () => {
  const data = await openData();
  fireEvent.click(within(data).getByRole("button", { name: /Game/ }));
  await column("/data/Game");
  fireEvent.click(action("Delete"));
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByText(LOADER)).toBeNull();
});

test("copy then paste, with a new name when one is taken", async () => {
  const data = await openData();
  fireEvent.click(within(data).getByRole("button", { name: /Game/ }));
  await column("/data/Game");
  fireEvent.click(action("Copy"));
  fireEvent.click(screen.getByRole("button", { name: "Up" }));
  fireEvent.click(action("Paste Game"));
  const dialog = await screen.findByRole("dialog", { name: "Game is already there" });
  expect((within(dialog).getByRole("textbox", { name: "Copy as" }) as HTMLInputElement).value).toBe("Game (2)");
  fireEvent.click(within(dialog).getByRole("button", { name: "Paste" }));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(posts).toEqual(["/api/files/copy?path=%2Fdata%2FGame&dest=%2Fdata", "/api/files/copy?path=%2Fdata%2FGame&dest=%2Fdata&name=Game+%282%29"]);
});

test("cut then paste moves it, with a new name when one is taken, and the cut is used up", async () => {
  const data = await openData();
  fireEvent.click(within(data).getByRole("button", { name: /Game/ }));
  await column("/data/Game");
  fireEvent.click(action("Cut"));
  expect(action("Cancel moving Game")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Up" }));
  fireEvent.click(action("Paste Game"));
  const dialog = await screen.findByRole("dialog", { name: "Game is already there" });
  expect((within(dialog).getByRole("textbox", { name: "Move as" }) as HTMLInputElement).value).toBe("Game (2)");
  fireEvent.click(within(dialog).getByRole("button", { name: "Paste" }));
  await vi.waitFor(() => expect(action("Paste").disabled).toBe(true));
  expect(posts).toEqual(["/api/files/move?path=%2Fdata%2FGame&dest=%2Fdata", "/api/files/move?path=%2Fdata%2FGame&dest=%2Fdata&name=Game+%282%29"]);
});

test("upload sends a picked file into the open folder, shows it in the dock, says why when refused, and offers Replace or Keep both when taken (#265)", async () => {
  await openData();
  const picker = screen.getByLabelText("File to upload") as HTMLInputElement;
  tasks = [{ id: 1, kind: "upload", from: "game.bin", to: "/data/game.bin", state: "running", done: 3, total: 6, error: null }];
  fireEvent.change(picker, { target: { files: [new File(["abcdef"], "game.bin")] } });
  await vi.waitFor(() => expect(uploads).toEqual([{ url: "/api/files/upload?path=%2Fdata&name=game.bin&size=6", body: "abcdef" }]));
  const dock = await screen.findByRole("region", { name: "Moves" });
  expect(dock.querySelector(".task-title")!.textContent).toBe("Upload game.bin → /data");

  fireEvent.change(picker, { target: { files: [new File(["z"], "busy.bin")] } });
  expect((await screen.findByRole("alert")).textContent).toBe("Could not upload busy.bin: wait for the running task");
  expect(uploads).toHaveLength(1);

  fireEvent.change(picker, { target: { files: [new File(["xy"], "notes.txt")] } });
  let dialog = await screen.findByRole("dialog", { name: "notes.txt is already there" });
  expect(within(dialog).getAllByRole("button").map((b) => b.textContent)).toEqual(["Cancel", "Keep both as notes (2).txt", "Replace"]);
  expect(dialog.textContent).toContain("needs room for both");
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep both as notes (2).txt" }));
  await vi.waitFor(() => expect(uploads[1]).toEqual({ url: "/api/files/upload?path=%2Fdata&name=notes%20(2).txt&size=2", body: "xy" }));
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.change(picker, { target: { files: [new File(["new"], "notes.txt")] } });
  dialog = await screen.findByRole("dialog", { name: "notes.txt is already there" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Replace" }));
  await vi.waitFor(() => expect(uploads[2]).toEqual({ url: "/api/files/upload?path=%2Fdata&name=notes.txt&size=3&replace=1", body: "new" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("upload folder sends the picked folder as one tar, keeps both or replaces when taken, and says when there's nothing to send", async () => {
  await openData();
  const picker = screen.getByLabelText("Folder to upload") as HTMLInputElement;
  const picked = (path: string, data: string) => Object.defineProperty(new File([data], path.split("/").pop()!), "webkitRelativePath", { value: path });
  fireEvent.change(picker, { target: { files: [picked("Tool/bin/run.elf", "elf"), picked("Tool/readme.txt", "hi")] } });
  await vi.waitFor(() => expect(uploads).toHaveLength(1));
  expect(picker.hasAttribute("webkitdirectory")).toBe(true);
  expect(uploads[0].url).toBe(`/api/files/upload?path=%2Fdata&name=Tool&size=${6 * 512 + 1024}&tar=1`);
  expect(uploads[0].body.match(/(?<=^|\0)Tool\/[\w/.]*/g)).toEqual(["Tool/", "Tool/bin/", "Tool/bin/run.elf", "Tool/readme.txt"]);

  fireEvent.change(picker, { target: { files: [picked("notes.txt/a", "a")] } });
  let dialog = await screen.findByRole("dialog", { name: "notes.txt is already there" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep both as notes (2).txt" }));
  await vi.waitFor(() => expect(uploads[1].url).toMatch(/name=notes%20\(2\).txt&size=\d+&tar=1$/));
  expect(uploads[1].body).toContain("notes (2).txt/a");
  fireEvent.change(picker, { target: { files: [picked("notes.txt/a", "a")] } });
  dialog = await screen.findByRole("dialog", { name: "notes.txt is already there" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Replace" }));
  await vi.waitFor(() => expect(uploads[2].url).toMatch(/name=notes.txt&size=\d+&tar=1&replace=1$/));

  fireEvent.change(picker, { target: { files: [] } });
  expect((await screen.findByRole("alert")).textContent).toBe("Nothing to upload: the folder is empty or this browser can't pick folders.");
});

test("the dock follows an upload even when its task reaches Haul after the first look, and refreshes when it ends", async () => {
  await openData();
  let sent = () => {};
  sending = new Promise((done) => (sent = done));
  fireEvent.change(screen.getByLabelText("File to upload"), { target: { files: [new File(["abc"], "slow.bin")] } });
  await vi.waitFor(() => expect(uploads).toHaveLength(1));
  await new Promise((r) => setTimeout(r, 1500));
  expect(screen.queryByRole("region", { name: "Moves" })).toBeNull();
  tasks = [{ id: 7, kind: "upload", from: "slow.bin", to: "/data/slow.bin", state: "running", done: 1, total: 3, error: null }];
  const dock = await screen.findByRole("region", { name: "Moves" }, { timeout: 2000 });
  expect(dock.querySelector(".task-title")!.textContent).toBe("Upload slow.bin → /data");
  const reads = requested.filter((p) => p === "/data").length;
  tasks = [{ ...(tasks[0] as object), state: "done", done: 3 }];
  sent();
  await vi.waitFor(() => expect(requested.filter((p) => p === "/data").length).toBeGreaterThan(reads), { timeout: 3000 });
}, 10000);

test("an upload stops sending once its task ends (cancelled in the dock), quietly, and an older task for the same file doesn't count", async () => {
  await openData();
  const old = { id: 4, kind: "upload", from: "stop.bin", to: "/data/stop.bin", state: "canceled", done: 1, total: 3, error: null };
  tasks = [old];
  sending = new Promise(() => {});
  fireEvent.change(screen.getByLabelText("File to upload"), { target: { files: [new File(["abc"], "stop.bin")] } });
  await vi.waitFor(() => expect(uploads).toHaveLength(1));
  await new Promise((r) => setTimeout(r, 1500));
  expect(aborted).toBe(0);
  tasks = [old, { ...old, id: 5 }];
  await vi.waitFor(() => expect(aborted).toBe(1), { timeout: 3000 });
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole("alert")).toBeNull();
}, 10000);

test("a download's error answer, which lands in the hidden frame, is shown; a file leaves nothing to show", async () => {
  await openData();
  const frame = screen.getByTitle("Downloads") as HTMLIFrameElement;
  expect(frame.name).toBe("haul-download");
  fireEvent.load(frame);
  expect(screen.queryByRole("dialog")).toBeNull();
  frame.contentDocument!.body.textContent = '{"error":"in use by another task"}';
  fireEvent.load(frame);
  const dialog = await screen.findByRole("dialog", { name: "Could not download" });
  expect(within(dialog).getByRole("alert").textContent).toBe("in use by another task");
  fireEvent.click(within(dialog).getByRole("button", { name: "OK" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("closing or reloading the tab asks first only while this page sends an upload", async () => {
  await openData();
  const leave = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(leave()).toBe(false);
  let sent = () => {};
  sending = new Promise((done) => (sent = done));
  fireEvent.change(screen.getByLabelText("File to upload"), { target: { files: [new File(["abc"], "leave.bin")] } });
  await vi.waitFor(() => expect(leave()).toBe(true));
  sent();
  await vi.waitFor(() => expect(leave()).toBe(false));
});

test("upload is off where nothing can be added, and hidden in the PS5's browser", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Files" }));
  await column("/");
  expect(action("Upload file").disabled).toBe(true);
  expect(action("Upload folder").disabled).toBe(true);
  cleanup();
  const ua = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
  Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (PlayStation; PlayStation 5/13.00) AppleWebKit/605.1.15", configurable: true });
  try {
    await openData();
    expect(within(bar()).queryByRole("button", { name: /Upload/ })).toBeNull();
    expect(screen.queryByLabelText("File to upload")).toBeNull();
    expect(screen.queryByLabelText("Folder to upload")).toBeNull();
  } finally {
    if (ua) Object.defineProperty(window.navigator, "userAgent", ua);
    else delete (window.navigator as { userAgent?: string }).userAgent;
  }
});

test("after queueing, the dock says what a copy or delete is doing", async () => {
  const data = await openData();
  fireEvent.click(within(data).getByRole("button", { name: /notes.txt/ }));
  fireEvent.keyDown(window, { key: "Escape" });
  tasks = [
    { id: 1, kind: "copy", from: "/data/Game", to: "/mnt/usb0/Game", state: "running", done: 1, total: 4, error: null },
    { id: 2, kind: "delete", from: "/data/notes.txt", to: null, state: "queued", done: 0, total: 0, error: null },
    { id: 3, kind: "remove languages", from: "/data/Game", to: "/data/.Game.languages", state: "queued", done: 0, total: 9, error: null },
  ];
  fireEvent.click(action("Delete"));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Delete notes.txt" })).getByRole("button", { name: "Delete" }));
  const dock = await screen.findByRole("region", { name: "Moves" });
  expect(Array.from(dock.querySelectorAll(".task-title")).map((t) => t.textContent)).toEqual(["Remove languages Game", "Delete notes.txt", "Copy Game → /mnt/usb0"]);
});

test("one click selects a file, and double click, Enter or View opens it", async () => {
  const data = await openData();
  const notes = within(data).getByRole("button", { name: /notes.txt/ });
  fireEvent.click(notes);
  expect(notes.getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(action("View"));
  expect(screen.getByRole("dialog", { name: "View notes.txt" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.doubleClick(notes);
  expect(screen.getByRole("dialog", { name: "View notes.txt" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.keyDown(notes, { key: "Enter" });
  expect(screen.getByRole("dialog", { name: "View notes.txt" })).toBeTruthy();
});

test("a pending copy stays for more pastes until it is cancelled with its button or Esc", async () => {
  const data = await openData();
  fireEvent.click(within(data).getByRole("button", { name: /notes.txt/ }));
  fireEvent.click(action("Copy"));
  fireEvent.click(action("Cancel copying notes.txt"));
  expect(action("Paste").disabled).toBe(true);

  fireEvent.click(action("Copy"));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(action("Paste").disabled).toBe(true);

  listings["/data"].entries.push(entry("other.txt", false, true, 1));
  fireEvent.click(action("Copy"));
  fireEvent.click(within(data).getByRole("button", { name: /Game/ }));
  await column("/data/Game");
  fireEvent.click(action("Paste notes.txt"));
  fireEvent.click(action("Paste notes.txt"));
  await vi.waitFor(() => expect(posts).toHaveLength(2));
  expect(posts).toEqual(["/api/files/copy?path=%2Fdata%2Fnotes.txt&dest=%2Fdata%2FGame", "/api/files/copy?path=%2Fdata%2Fnotes.txt&dest=%2Fdata%2FGame"]);
  listings["/data"].entries.pop();
});

test("deleting a folder also drops a pending copy of something inside it", async () => {
  listings["/data/Game"].entries.push(entry("save.dat", false, true, 1));
  const data = await openData();
  fireEvent.click(within(data).getByRole("button", { name: /Game/ }));
  fireEvent.click(within(await column("/data/Game")).getByRole("button", { name: /save.dat/ }));
  fireEvent.click(action("Copy"));
  fireEvent.click(within(data).getByRole("button", { name: /Game/ }));
  fireEvent.click(action("Delete"));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Delete Game" })).getByRole("button", { name: "Delete" }));
  await vi.waitFor(() => expect(action("Paste").disabled).toBe(true));
  listings["/data/Game"].entries.pop();
});

test("download sends the selected file or folder to the browser as a plain GET, and is off where the server would refuse", async () => {
  const data = await openData();
  const download = action("Download");
  fireEvent.click(within(data).getByRole("button", { name: /Game/ }));
  expect(download.disabled).toBe(false);
  expect([download.form!.method, new URL(download.form!.action).pathname]).toEqual(["get", "/api/files/download"]);
  expect(new FormData(download.form!).get("path")).toBe("/data/Game");
  // Into the hidden frame, so Haul's page never navigates (which stopped a running upload in Edge).
  expect(download.form!.target).toBe("haul-download");
  fireEvent.click(within(await column("/")).getByRole("button", { name: "system" }));
  expect(download.disabled).toBe(true);
});

test("when a reload no longer lists the selected item, nothing is selected", async () => {
  const { rerender } = render(<Files />);
  fireEvent.click(await screen.findByRole("button", { name: "data" }));
  fireEvent.click(within(await column("/data")).getByRole("button", { name: /notes\.txt/ }));
  expect(action("Copy").disabled).toBe(false);
  const before = listings["/data"];
  listings["/data"] = { ...before, entries: before.entries.filter((e) => e.name !== "notes.txt") };
  try {
    rerender(<Files refresh={1} />);
    await vi.waitFor(() => expect(screen.getByText("Select a file or folder")).toBeTruthy());
    for (const name of ["Copy", "Cut", "Delete"]) expect(action(name).disabled, name).toBe(true);
  } finally {
    listings["/data"] = before;
  }
});

test("Info measures a folder and names its game, with a busy state while it runs", async () => {
  const data = await openData();
  expect(action("Info").disabled).toBe(true);
  fireEvent.click(within(data).getByRole("button", { name: /notes.txt/ }));
  expect(action("Info").disabled).toBe(true);
  fireEvent.click(within(data).getByRole("button", { name: /Game/ }));
  fireEvent.click(action("Info"));
  const dialog = screen.getByRole("dialog", { name: "Info: Game" });
  expect(within(dialog).getByText("Measuring…")).toBeTruthy();
  await within(dialog).findByText("Astro Bot");
  const rows = Array.from(dialog.querySelectorAll("dt"), (dt) => `${dt.textContent}: ${dt.nextElementSibling!.textContent}`);
  expect(rows).toEqual(["Game: Astro Bot", "Title ID: PPSA05555", "Version: v01.002.000", "Size: 3.0 GB", "Files: 1234"]);
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close" }));
  // The areas behind stop scrolling while it's open (css.test.ts checks the rules).
  expect(document.documentElement.classList.contains("dialog-open")).toBe(true);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.documentElement.classList.contains("dialog-open")).toBe(false);
});

/** Opens Info on the game folder and reads its rows once the languages are in. */
async function gameInfoRows() {
  const data = await openData();
  fireEvent.click(within(data).getByRole("button", { name: /Game/ }));
  fireEvent.click(action("Info"));
  const dialog = screen.getByRole("dialog", { name: "Info: Game" });
  await within(dialog).findByText("Languages");
  return Array.from(dialog.querySelectorAll("dt"), (dt) => `${dt.textContent}: ${dt.nextElementSibling!.textContent}`).slice(5);
}

test("Info lists a game folder's languages that have files of their own, biggest first, the default and undeclared ones marked", async () => {
  languages = [
    { tag: "en-US", name: "English", declared: true, size: 2 * GB, default: true },
    { tag: "fr-FR", name: "French", declared: true, size: 3 * GB, default: false },
    { tag: "de-DE", name: "German", declared: true, size: 0, default: false },
    { tag: "ko-KR", name: "Korean", declared: false, size: 1 * GB, default: false },
  ];
  expect(await gameInfoRows()).toEqual([
    "Languages: 3 declared",
    "French (fr-FR): 3.0 GB",
    "English (en-US), default: 2.0 GB",
    "Korean (ko-KR), not declared: 1.0 GB",
  ]);
});

test("Info says a game folder's language sizes are unknown when its walk couldn't read everything", async () => {
  languages = [
    { tag: "en-US", name: "English", declared: true, size: null, default: true },
    { tag: "fr-FR", name: "French", declared: true, size: null, default: false },
  ];
  expect(await gameInfoRows()).toEqual(["Languages: unknown"]);
});

test("Info lists an LZ4 game's languages", async () => {
  languages = [
    { tag: "en-US", name: "English", declared: true, size: 0, default: true },
    { tag: "fr-FR", name: "French", declared: true, size: GB, default: false },
  ];
  packing = "lz4";
  expect(await gameInfoRows()).toEqual(["Languages: 2 declared", "French (fr-FR): 1.0 GB"]);
});

const zstdLanguages: Language[] = [
  { tag: "en-US", name: "English", declared: true, size: GB / 2, default: true },
  { tag: "fr-FR", name: "French", declared: true, size: GB, default: false },
  { tag: "de-DE", name: "German", declared: true, size: GB / 4, default: false },
  { tag: "ko-KR", name: "Korean", declared: false, size: GB / 2, default: false },
  { tag: "it-IT", name: "Italian", declared: true, size: 0, default: false },
];

test("Remove languages keeps the ticked ones, starting with the default and the console's, which can't be unticked", async () => {
  languages = zstdLanguages;
  packing = "zstd";
  await gameInfoRows();
  const dialog = screen.getByRole("dialog", { name: "Info: Game" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove languages…" }));
  const boxes = within(dialog).getAllByRole("checkbox") as HTMLInputElement[];
  expect(boxes.map((b) => [b.parentElement!.firstChild!.nextSibling!.textContent, b.checked, b.disabled])).toEqual([
    ["French (fr-FR)", false, false],
    ["English (en-US)", true, true],
    ["Korean (ko-KR)", false, false],
    ["German (de-DE)", true, true],
  ]);
  // Game is 3 GB: what's left of it has to fit while the packs are written again.
  expect(within(dialog).getByText(/^Frees/).textContent).toBe("Frees 1.5 GB once you confirm. Start the game once before you do. Needs about 1.5 GB free on this drive while it works.");
  fireEvent.click(boxes[2]);
  expect(within(dialog).getByText(/^Frees/).textContent).toBe("Frees 1.0 GB once you confirm. Start the game once before you do. Needs about 2.0 GB free on this drive while it works.");
  expect(within(dialog).getByText(/can crash if a removed language is picked/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(posts).toEqual(["/api/files/languages/remove?path=%2Fdata%2FGame&remove=fr-FR"]);
});

test("Remove languages says when the new packs don't fit, and stays open", async () => {
  languages = zstdLanguages;
  packing = "zstd";
  await gameInfoRows();
  const dialog = screen.getByRole("dialog", { name: "Info: Game" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove languages…" }));
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /French/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  expect((await within(dialog).findByRole("alert")).textContent).toBe("Not enough space: needs 2.0 GB, 1.0 GB free.");
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Korean/ }));
  expect((within(dialog).getByRole("button", { name: "Remove" }) as HTMLButtonElement).disabled).toBe(true);
});

test("removed languages show in Info with Put back and Confirm, and can't be removed again meanwhile", async () => {
  languages = zstdLanguages;
  packing = "zstd";
  shelf = { languages: ["fr-FR", "pt-BR"], size: 30 * GB };
  expect((await gameInfoRows()).at(-1)).toBe("Removed: French (fr-FR), pt-BR");
  const dialog = screen.getByRole("dialog", { name: "Info: Game" });
  expect(within(dialog).queryByRole("button", { name: "Remove languages…" })).toBeNull();
  within(dialog).getByText("Start the game once, then Confirm.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm, frees 30.0 GB" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(action("Info"));
  fireEvent.click(await screen.findByRole("button", { name: "Put back" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(posts).toEqual(["/api/files/languages/confirm?path=%2Fdata%2FGame", "/api/files/languages/restore?path=%2Fdata%2FGame"]);
});

test("Remove languages in a plain folder needs no free space", async () => {
  languages = zstdLanguages;
  await gameInfoRows();
  const dialog = screen.getByRole("dialog", { name: "Info: Game" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove languages…" }));
  expect(within(dialog).getByText(/^Frees/).textContent).toBe("Frees 1.5 GB once you confirm. Start the game once before you do.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(posts).toEqual(["/api/files/languages/remove?path=%2Fdata%2FGame&remove=fr-FR%2Cko-KR"]);
});

test("Info offers no removal for an LZ4 game", async () => {
  languages = zstdLanguages;
  packing = "lz4";
  await gameInfoRows();
  expect(screen.queryByRole("button", { name: "Remove languages…" })).toBeNull();
});

test("Info says when no language has files of its own", async () => {
  languages = zstdLanguages.map((l) => ({ ...l, size: 0 }));
  expect(await gameInfoRows()).toEqual(["Languages: 4 declared, none in files of their own"]);
  expect(screen.queryByRole("button", { name: "Remove languages…" })).toBeNull();
});

test("Info reads a package or disk image as one game file, without a file count, and stays off for other files", async () => {
  const before = listings["/data"];
  listings["/data"] = { ...before, entries: [...before.entries, entry("Saros.exfat", false, true, GB), entry("Sol.PKG", false, true, 10), entry("tool.elf", false, true, 10)] };
  try {
    const data = await openData();
    fireEvent.click(within(data).getByRole("button", { name: /tool\.elf/ }));
    expect(action("Info").disabled).toBe(true);
    fireEvent.click(within(data).getByRole("button", { name: /Sol\.PKG/ }));
    expect(action("Info").disabled).toBe(false);
    fireEvent.click(within(data).getByRole("button", { name: /Saros\.exfat/ }));
    fireEvent.click(action("Info"));
    const dialog = screen.getByRole("dialog", { name: "Info: Saros.exfat" });
    await within(dialog).findByText("PPSA07632");
    const rows = Array.from(dialog.querySelectorAll("dt"), (dt) => `${dt.textContent}: ${dt.nextElementSibling!.textContent}`);
    expect(rows).toEqual(["Game: Saros.exfat", "Title ID: PPSA07632", "Size: 1.0 GB"]);
  } finally {
    listings["/data"] = before;
  }
});

test("Info is greyed out for folders off a game drive", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Files" }));
  fireEvent.click(await screen.findByRole("button", { name: "system" }));
  expect(action("Info").disabled).toBe(true);
});
