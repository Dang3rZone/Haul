import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

type Task = { id: number; from: string; to: string; state: string; done: number; total: number; error: string | null };

let server: Server;
let root: string;
const at = (path: string) => join(root, path);

function file(path: string, content: string | Buffer = "") {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), content);
}

function game(path: string) {
  file(`${path}/sce_sys/param.json`, '{ "titleId": "PPSA01234" }');
  file(`${path}/eboot.bin`, Buffer.alloc(3000, 7));
  file(`${path}/data/pak.bin`, Buffer.alloc(5000, 9));
}

function move(path: string, dest: string, name?: string) {
  const params = new URLSearchParams({ path: at(path), dest: at(dest), ...(name ? { name } : {}) });
  return fetch(`${server.base}/api/move?${params}`, { method: "POST", headers: { "X-Haul": "1" } });
}

async function tasks(): Promise<Task[]> {
  return (await (await fetch(server.base + "/api/tasks")).json()).tasks;
}

async function finished(id: number): Promise<Task> {
  for (let i = 0; i < 200; i++) {
    const task = (await tasks()).find((t) => t.id === id)!;
    if (task.state !== "queued" && task.state !== "running") return task;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`task ${id} did not finish`);
}

async function moveAndWait(path: string, dest: string, name?: string) {
  const response = await move(path, dest, name);
  expect(response.status).toBe(202);
  return finished((await response.json()).id);
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-move-"));
  for (const dir of ["user", "data", "mnt/ext1", "mnt/usb0"]) mkdirSync(at(dir), { recursive: true });
  // USB 1 stands in for a FAT32 drive.
  server = await startServer(root, { HAUL_FAT32: at("mnt/usb0"), HAUL_NOTIFY: at("notify.log"), HAUL_SLOW_COPY: "20" });
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("moves a game folder to another drive's homebrew folder, creating it", async () => {
  game("data/PPSA01234");
  const task = await moveAndWait("data/PPSA01234", "mnt/ext1/homebrew");
  expect(task).toMatchObject({ state: "done", done: 8000 + 26, total: 8000 + 26, error: null });
  expect(task.to).toBe(at("mnt/ext1/homebrew/PPSA01234"));
  expect(readFileSync(at("mnt/ext1/homebrew/PPSA01234/data/pak.bin"))).toEqual(Buffer.alloc(5000, 9));
  expect(existsSync(at("data/PPSA01234"))).toBe(false);
  expect(readdirSync(at("mnt/ext1/homebrew"))).toEqual(["PPSA01234"]);
});

test("moves an image file to another drive's root", async () => {
  file("mnt/ext1/Game.exfat", Buffer.alloc(4096, 1));
  expect(await moveAndWait("mnt/ext1/Game.exfat", "mnt/usb0")).toMatchObject({ state: "done", total: 4096 });
  expect(readFileSync(at("mnt/usb0/Game.exfat"))).toEqual(Buffer.alloc(4096, 1));
  expect(existsSync(at("mnt/ext1/Game.exfat"))).toBe(false);
});

test("moves into etaHEN/games, creating both folders, and lists the game there", async () => {
  game("data/Saros");
  expect(await moveAndWait("data/Saros", "mnt/ext1/etaHEN/games")).toMatchObject({ state: "done" });
  expect(readFileSync(at("mnt/ext1/etaHEN/games/Saros/eboot.bin"))).toEqual(Buffer.alloc(3000, 7));
  const { games } = await (await fetch(server.base + "/api/games")).json();
  expect(games.map((g: { path: string }) => g.path)).toContain(at("mnt/ext1/etaHEN/games/Saros"));
});

test("moves a package file", async () => {
  file("data/Game.pkg", "pkg");
  expect(await moveAndWait("data/Game.pkg", "mnt/usb0")).toMatchObject({ state: "done" });
  expect(readFileSync(at("mnt/usb0/Game.pkg"), "utf8")).toBe("pkg");
});

test("moves within a drive, root to homebrew, by renaming", async () => {
  file("mnt/usb0/tool.elf", "elf");
  expect(await moveAndWait("mnt/usb0/tool.elf", "mnt/usb0/homebrew")).toMatchObject({ state: "done", total: 0 });
  expect(readFileSync(at("mnt/usb0/homebrew/tool.elf"), "utf8")).toBe("elf");
});

test("a name clash is refused with a free name to use instead", async () => {
  game("data/Clash");
  game("mnt/usb0/Clash");
  game("mnt/usb0/Clash (2)");
  const response = await move("data/Clash", "mnt/usb0");
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "exists", suggestion: "Clash (3)" });
  expect(await moveAndWait("data/Clash", "mnt/usb0", "Clash (3)")).toMatchObject({ state: "done" });
  expect(existsSync(at("mnt/usb0/Clash (3)/eboot.bin"))).toBe(true);
});

test("a file's suggested name keeps its extension", async () => {
  file("data/Dup.exfat", "a");
  file("mnt/ext1/Dup.exfat", "b");
  expect(await (await move("data/Dup.exfat", "mnt/ext1")).json()).toEqual({ error: "exists", suggestion: "Dup (2).exfat" });
});

test("a move that does not fit is refused before anything is copied", async () => {
  const drive = (await (await fetch(server.base + "/api/drives")).json()).drives.find((d: { id: string }) => d.id === "m2");
  file("data/Huge.exfat");
  truncateSync(at("data/Huge.exfat"), drive.free + 1024 ** 3);
  const response = await move("data/Huge.exfat", "mnt/ext1");
  expect(response.status).toBe(507);
  expect(await response.json()).toMatchObject({ error: "not enough space" });
  expect(existsSync(at("mnt/ext1/Huge.exfat"))).toBe(false);
  rmSync(at("data/Huge.exfat"));
});

test("a file over 4 GB is refused for a FAT32 drive before anything is queued", async () => {
  file("data/Big4.exfat");
  truncateSync(at("data/Big4.exfat"), 4 * 1024 ** 3);
  const response = await move("data/Big4.exfat", "mnt/usb0");
  expect(response.status).toBe(400);
  expect((await response.json()).error).toBe("a file is over 4 GB, which a FAT32 drive can't hold");
  expect(await tasks()).not.toContainEqual(expect.objectContaining({ from: at("data/Big4.exfat") }));
  rmSync(at("data/Big4.exfat"));
});

test("cancel stops a running copy, removes the partial copy and keeps the original, with no console notification", async () => {
  file("data/Big.exfat");
  truncateSync(at("data/Big.exfat"), 512 * 1024 ** 2);
  const big = await (await move("data/Big.exfat", "mnt/usb0")).json();
  game("data/Queued");
  const queued = await (await move("data/Queued", "mnt/usb0")).json();
  for (const id of [queued.id, big.id]) {
    expect((await fetch(`${server.base}/api/tasks/cancel?id=${id}`, { method: "POST", headers: { "X-Haul": "1" } })).status).toBe(200);
  }
  expect((await finished(big.id)).state).toBe("canceled");
  expect((await finished(queued.id)).state).toBe("canceled");
  expect(existsSync(at("data/Big.exfat")) && existsSync(at("data/Queued/eboot.bin"))).toBe(true);
  expect(readdirSync(at("mnt/usb0")).filter((n) => n.startsWith(".haul-") || n === "Big.exfat" || n === "Queued")).toEqual([]);
  const notes = existsSync(at("notify.log")) ? readFileSync(at("notify.log"), "utf8") : "";
  expect(notes).not.toMatch(/Big\.exfat|Queued/);
  rmSync(at("data/Big.exfat"));
});

test.each([
  ["a folder that is not a game", "data/notagame", "mnt/usb0", 404],
  ["a destination that is not a drive's root or homebrew", "data/Valid", "mnt/usb0/other", 404],
  ["the folder it is already in", "data/Valid", "data", 409],
])("refuses %s", async (_, path, dest, status) => {
  mkdirSync(at("data/notagame"), { recursive: true });
  game("data/Valid");
  expect((await move(path, dest)).status).toBe(status);
});

test("refuses a name with a slash and a missing path", async () => {
  game("data/Named");
  expect((await move("data/Named", "mnt/usb0", "a/b")).status).toBe(400);
  expect((await fetch(`${server.base}/api/move`, { method: "POST", headers: { "X-Haul": "1" } })).status).toBe(400);
});

test("cancel of an unknown task is 404", async () => {
  expect((await fetch(`${server.base}/api/tasks/cancel?id=99999`, { method: "POST", headers: { "X-Haul": "1" } })).status).toBe(404);
});
