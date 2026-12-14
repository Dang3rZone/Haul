import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;
let root: string;

function file(path: string, content: string | Buffer = "") {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

const post = async (action: string, params: Record<string, string>) => {
  const res = await fetch(`${server.base}/api/files/${action}?${new URLSearchParams(params)}`, { method: "POST", headers: { "X-Haul": "1" } });
  return { status: res.status, body: await res.json() };
};
const at = (path: string) => join(root, path);

async function settle() {
  for (let i = 0; i < 100; i++) {
    const { tasks } = await (await fetch(server.base + "/api/tasks")).json();
    if (!tasks.some((t: { state: string }) => t.state === "queued" || t.state === "running")) return tasks;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("tasks never finished");
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-actions-"));
  file("data/homebrew/Game/eboot.bin", Buffer.alloc(100, 1));
  file("data/notes.txt", "hi");
  file("user/app/PPSA00001/eboot.bin", Buffer.alloc(10, 2));
  file("mnt/usb0/user/app/PPSA00002/eboot.bin", "");
  file("system/thing.bin", "x");
  server = await startServer(root, { HAUL_SLOW_COPY: "20" });
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("listings say where things can be changed: game drives, but not the console's user folder", async () => {
  const data = await (await fetch(`${server.base}/api/files?path=${encodeURIComponent(at("data"))}`)).json();
  expect(data.writable).toBe(true);
  expect(data.entries.every((e: { writable: boolean }) => e.writable)).toBe(true);
  const usb = await (await fetch(`${server.base}/api/files?path=${encodeURIComponent(at("mnt/usb0"))}`)).json();
  expect(usb.writable).toBe(true);
  expect(usb.entries.map((e: { name: string; writable: boolean }) => [e.name, e.writable])).toEqual([["user", false]]);
  const user = await (await fetch(`${server.base}/api/files?path=${encodeURIComponent(at("user"))}`)).json();
  expect(user.writable).toBe(false);
});

test("new folder", async () => {
  expect(await post("mkdir", { path: at("data"), name: "Backups" })).toEqual({ status: 201, body: { path: at("data/Backups") } });
  expect((await post("mkdir", { path: at("data"), name: "Backups" })).status).toBe(409);
  expect((await post("mkdir", { path: at("data"), name: ".." })).status).toBe(400);
  expect((await post("mkdir", { path: at("system"), name: "x" })).status).toBe(403);
  expect((await post("mkdir", { path: at("mnt/usb0/user"), name: "x" })).status).toBe(403);
});

test("rename", async () => {
  expect(await post("rename", { path: at("data/notes.txt"), name: "readme.txt" })).toEqual({ status: 200, body: { path: at("data/readme.txt") } });
  expect(readFileSync(at("data/readme.txt"), "utf8")).toBe("hi");
  expect((await post("rename", { path: at("data/readme.txt"), name: "homebrew" })).status).toBe(409);
  expect((await post("rename", { path: at("data"), name: "stuff" })).status).toBe(403);
  expect((await post("rename", { path: at("mnt/usb0/user/app/PPSA00002"), name: "x" })).status).toBe(403);
});

test("copy keeps the original, offers a new name on a clash, and can back up an installed game", async () => {
  expect((await post("copy", { path: at("data/homebrew/Game"), dest: at("mnt/usb0") })).status).toBe(202);
  expect((await post("copy", { path: at("user/app/PPSA00001"), dest: at("mnt/usb0") })).status).toBe(202);
  const tasks = await settle();
  expect(tasks.slice(-2).map((t: { kind: string; state: string }) => [t.kind, t.state])).toEqual([["copy", "done"], ["copy", "done"]]);
  expect(readFileSync(at("mnt/usb0/Game/eboot.bin"))).toEqual(Buffer.alloc(100, 1));
  expect(existsSync(at("data/homebrew/Game/eboot.bin"))).toBe(true);
  expect(existsSync(at("mnt/usb0/PPSA00001/eboot.bin"))).toBe(true);
  expect(await post("copy", { path: at("data/homebrew/Game"), dest: at("mnt/usb0") })).toEqual({ status: 409, body: { error: "exists", suggestion: "Game (2)" } });
  expect((await post("copy", { path: at("data/homebrew/Game"), dest: at("mnt/usb0"), name: "Game (2)" })).status).toBe(202);
  await settle();
  expect(existsSync(at("mnt/usb0/Game (2)/eboot.bin"))).toBe(true);
});

test("copying into the same folder offers a new name instead of refusing", async () => {
  file("data/save.dat", "s");
  expect(await post("copy", { path: at("data/save.dat"), dest: at("data") })).toEqual({ status: 409, body: { error: "exists", suggestion: "save (2).dat" } });
  expect((await post("copy", { path: at("data/save.dat"), dest: at("data"), name: "save (2).dat" })).status).toBe(202);
  await settle();
  expect(readFileSync(at("data/save (2).dat"), "utf8")).toBe("s");
});

test("copy refuses system folders and copying a folder into itself", async () => {
  expect((await post("copy", { path: at("data/homebrew/Game"), dest: at("system") })).status).toBe(403);
  expect((await post("copy", { path: at("system/thing.bin"), dest: at("data") })).status).toBe(403);
  expect((await post("copy", { path: at("data/homebrew"), dest: at("data/homebrew/Game") })).status).toBe(400);
});

test("move renames on the same drive, copies across drives and notes the hidden copy for the next start", async () => {
  file("data/Moved/a.bin", Buffer.alloc(50, 3));
  expect((await post("move", { path: at("data/Moved"), dest: at("data/homebrew") })).status).toBe(202);
  await settle();
  expect(existsSync(at("data/Moved"))).toBe(false);
  expect((await post("move", { path: at("data/homebrew/Moved"), dest: at("mnt/usb0") })).status).toBe(202);
  const tasks = await settle();
  expect(tasks.slice(-2).map((t: { kind: string; state: string }) => [t.kind, t.state])).toEqual([["move", "done"], ["move", "done"]]);
  expect(readFileSync(at("mnt/usb0/Moved/a.bin"))).toEqual(Buffer.alloc(50, 3));
  expect(existsSync(at("data/homebrew/Moved"))).toBe(false);
  expect(readFileSync(at("data/haul/temp"), "utf8")).toBe(at(`mnt/usb0/.haul-${tasks.at(-1).id}`));
});

test("a 255-byte name copies and moves across drives", async () => {
  const name = "ゲ".repeat(85);
  file(`data/${name}/a.bin`, "x");
  expect((await post("copy", { path: at(`data/${name}`), dest: at("mnt/usb0") })).status).toBe(202);
  await settle();
  expect((await post("move", { path: at(`mnt/usb0/${name}`), dest: at("data/homebrew") })).status).toBe(202);
  const tasks = await settle();
  expect(tasks.slice(-2).map((t: { state: string }) => t.state)).toEqual(["done", "done"]);
  expect(readFileSync(at(`data/${name}/a.bin`), "utf8")).toBe("x");
  expect(readFileSync(at(`data/homebrew/${name}/a.bin`), "utf8")).toBe("x");
  expect(existsSync(at(`mnt/usb0/${name}`))).toBe(false);
});

test("move refuses what Files can't take away: installed games, user folders, area tops and system folders", async () => {
  for (const path of ["user/app/PPSA00001", "mnt/usb0/user/app/PPSA00002", "data", "mnt/usb0", "system/thing.bin"]) {
    expect((await post("move", { path: at(path), dest: at("mnt/usb0/Game") })).status, path).toBe(403);
  }
  expect((await post("move", { path: at("data/homebrew/Game"), dest: at("system") })).status).toBe(403);
  expect((await post("move", { path: at("data/homebrew"), dest: at("data/homebrew/Game") })).status).toBe(400);
});

test("move refuses a folder while another task is using something inside it", async () => {
  file("data/Busy/Big.exfat");
  truncateSync(at("data/Busy/Big.exfat"), 512 * 1024 ** 2);
  const { body } = await post("copy", { path: at("data/Busy/Big.exfat"), dest: at("mnt/usb0") });
  expect(await post("move", { path: at("data/Busy"), dest: at("mnt/usb0") })).toEqual({ status: 409, body: { error: "in use by another task" } });
  await fetch(`${server.base}/api/tasks/cancel?id=${body.id}`, { method: "POST", headers: { "X-Haul": "1" } });
  await settle();
  rmSync(at("data/Busy"), { recursive: true });
});

test("delete removes a whole folder, but never an area's top folder, system folders or installed games", async () => {
  expect((await post("delete", { path: at("mnt/usb0/Game (2)") })).status).toBe(202);
  const tasks = await settle();
  expect(tasks[tasks.length - 1]).toMatchObject({ kind: "delete", to: null, state: "done" });
  expect(existsSync(at("mnt/usb0/Game (2)"))).toBe(false);
  expect((await post("delete", { path: at("data") })).status).toBe(403);
  expect((await post("delete", { path: at("mnt/usb0") })).status).toBe(403);
  expect((await post("delete", { path: at("user/app/PPSA00001") })).status).toBe(403);
  expect((await post("delete", { path: at("system/thing.bin") })).status).toBe(403);
  expect((await post("delete", { path: at("data/gone") })).status).toBe(404);
});
