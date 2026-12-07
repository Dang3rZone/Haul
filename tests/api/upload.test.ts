import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

type Task = { id: number; kind: string; from: string; to: string; state: string; done: number; total: number; error: string | null };

let server: Server;
let root: string;
const at = (path: string) => join(root, path);

const query = (dir: string, name: string, size: number, offset?: number) =>
  new URLSearchParams({ path: at(dir), name, size: String(size), ...(offset === undefined ? {} : { offset: String(offset) }) });

const check = (dir: string, name: string, size: number) => fetch(`${server.base}/api/files/upload?${query(dir, name, size)}`);

const upload = (dir: string, name: string, data: Buffer, offset = 0, size = data.length + offset) =>
  fetch(`${server.base}/api/files/upload?${query(dir, name, size, offset)}`, { method: "POST", headers: { "X-Haul": "1" }, body: new Uint8Array(data) });

/** Starts an upload of `size` bytes, sends `data` and leaves the request open. */
function openUpload(dir: string, name: string, size: number, data: Buffer) {
  const req = request(`${server.base}/api/files/upload?${query(dir, name, size, 0)}`, {
    method: "POST",
    headers: { "X-Haul": "1", "Content-Length": size },
  });
  req.on("error", () => {});
  req.write(data);
  return req;
}

async function tasks(): Promise<Task[]> {
  return (await (await fetch(server.base + "/api/tasks")).json()).tasks;
}

async function until<T>(get: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const value = await get();
    if (value !== undefined) return value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
}

const lastTask = () => tasks().then((all) => all[all.length - 1]);
const ended = () => until(async () => ((t) => (t.state === "running" ? undefined : t))(await lastTask()));
const temps = (dir: string) => readdirSync(at(dir)).filter((n) => n.startsWith(".haul-"));
const lastNotification = () => readFileSync(at("notify.log"), "utf8").trim().split("\n").pop();

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-upload-"));
  for (const dir of ["user/app", "data", "mnt/ext1/homebrew", "mnt/usb0"]) mkdirSync(at(dir), { recursive: true });
  // USB 1 stands in for a FAT32 drive.
  server = await startServer(root, { HAUL_FAT32: at("mnt/usb0"), HAUL_NOTIFY: at("notify.log") });
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("uploads a file into place as a task, through a hidden temp, and tells the console", async () => {
  const data = Buffer.alloc(3 * 1024 ** 2 + 5, 7);
  expect(await (await check("mnt/ext1/homebrew", "Game.exfat", data.length)).json()).toEqual({ offset: 0 });
  const response = await upload("mnt/ext1/homebrew", "Game.exfat", data);
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ path: at("mnt/ext1/homebrew/Game.exfat") });
  expect(readFileSync(at("mnt/ext1/homebrew/Game.exfat")).equals(data)).toBe(true);
  expect(temps("mnt/ext1/homebrew")).toEqual([]);
  expect(await lastTask()).toMatchObject({ kind: "upload", from: "Game.exfat", to: at("mnt/ext1/homebrew/Game.exfat"), state: "done", done: data.length, total: data.length });
  expect(lastNotification()).toBe("Haul: Game.exfat uploaded");
});

test("an empty file uploads too", async () => {
  expect((await upload("data", "empty.txt", Buffer.alloc(0))).status).toBe(201);
  expect(readFileSync(at("data/empty.txt")).length).toBe(0);
});

test("refuses a taken name with a free one, places Files can't change, a full drive and a file FAT32 can't hold", async () => {
  writeFileSync(at("data/Taken.pkg"), "a");
  expect(await (await check("data", "Taken.pkg", 1)).json()).toEqual({ error: "exists", suggestion: "Taken (2).pkg" });
  expect((await upload("data", "Taken.pkg", Buffer.from("b"))).status).toBe(409);
  expect(readFileSync(at("data/Taken.pkg"), "utf8")).toBe("a");
  expect((await check("user/app", "Game.pkg", 1)).status).toBe(403);
  expect((await check("data/missing", "Game.pkg", 1)).status).toBe(404);
  expect((await check("data", ".haul-1", 1)).status).toBe(400);
  const full = await check("data", "Huge.pkg", 2 ** 60);
  expect(full.status).toBe(507);
  expect(await full.json()).toMatchObject({ error: "not enough space" });
  expect(await (await check("mnt/usb0", "Big.pkg", 4 * 1024 ** 3)).json()).toEqual({ error: "the file is over 4 GB, which a FAT32 drive can't hold" });
});

test("a dropped connection keeps the half file, and the same upload resumes where it stopped", async () => {
  const data = Buffer.from(Array.from({ length: 10000 }, (_, i) => i % 251));
  const req = openUpload("mnt/ext1", "Resume.exfat", data.length, data.subarray(0, 4000));
  await until(async () => ((t) => (t?.to === at("mnt/ext1/Resume.exfat") ? t : undefined))(await lastTask()));
  await new Promise((r) => setTimeout(r, 100));
  req.destroy();
  expect(await ended()).toMatchObject({ state: "failed", error: "the connection was lost, upload it again to resume" });
  expect(temps("mnt/ext1")).toHaveLength(1);
  // Only the same destination, name and size resume.
  expect(await (await check("mnt/ext1", "Resume.exfat", data.length + 1)).json()).toEqual({ offset: 0 });
  expect(await (await check("mnt/ext1/homebrew", "Resume.exfat", data.length)).json()).toEqual({ offset: 0 });
  expect(await (await check("mnt/ext1", "Resume.exfat", data.length)).json()).toEqual({ offset: 4000 });
  const wrong = await upload("mnt/ext1", "Resume.exfat", data, 0);
  expect([wrong.status, await wrong.json()]).toEqual([409, { error: "resume", offset: 4000 }]);
  expect((await upload("mnt/ext1", "Resume.exfat", data.subarray(4000), 4000)).status).toBe(201);
  expect(readFileSync(at("mnt/ext1/Resume.exfat")).equals(data)).toBe(true);
  expect(temps("mnt/ext1")).toEqual([]);
});

test("starting a different upload deletes the previous half", async () => {
  const req = openUpload("data", "First.pkg", 5000, Buffer.alloc(2000, 1));
  await until(async () => ((t) => (t?.to === at("data/First.pkg") ? t : undefined))(await lastTask()));
  await new Promise((r) => setTimeout(r, 100));
  req.destroy();
  await ended();
  expect(temps("data")).toHaveLength(1);
  expect((await upload("data", "Second.pkg", Buffer.alloc(10, 2))).status).toBe(201);
  expect(temps("data")).toEqual([]);
  expect(await (await check("data", "First.pkg", 5000)).json()).toEqual({ offset: 0 });
});

test("cancel deletes the half file, and nothing else starts while an upload runs", async () => {
  const req = openUpload("data", "Cancel.pkg", 5 * 1024 ** 2, Buffer.alloc(2 * 1024 ** 2, 3));
  const task = await until(async () => ((t) => (t?.to === at("data/Cancel.pkg") ? t : undefined))(await lastTask()));
  expect((await check("data", "Other.pkg", 1)).status).toBe(409);
  expect(await (await check("data", "Other.pkg", 1)).json()).toEqual({ error: "wait for the running task" });
  expect((await fetch(`${server.base}/api/tasks/cancel?id=${task.id}`, { method: "POST", headers: { "X-Haul": "1" } })).status).toBe(200);
  req.write(Buffer.alloc(1024, 3));
  expect(await ended()).toMatchObject({ state: "canceled" });
  req.destroy();
  expect(temps("data")).toEqual([]);
  expect(existsSync(at("data/Cancel.pkg"))).toBe(false);
  expect(await (await check("data", "Cancel.pkg", 5 * 1024 ** 2)).json()).toEqual({ offset: 0 });
});

test("a task queued during an upload waits for it to end", async () => {
  writeFileSync(at("data/Wait.pkg"), "w");
  const req = openUpload("data", "During.pkg", 2000, Buffer.alloc(1000, 4));
  await until(async () => ((t) => (t?.to === at("data/During.pkg") ? t : undefined))(await lastTask()));
  const params = new URLSearchParams({ path: at("data/Wait.pkg"), dest: at("mnt/ext1") });
  const copy = await (await fetch(`${server.base}/api/files/copy?${params}`, { method: "POST", headers: { "X-Haul": "1" } })).json();
  await new Promise((r) => setTimeout(r, 200));
  expect((await tasks()).find((t) => t.id === copy.id)).toMatchObject({ state: "queued" });
  req.end(Buffer.alloc(1000, 4));
  expect(await until(async () => ((t) => (t?.state === "done" ? t : undefined))((await tasks()).find((t) => t.id === copy.id)))).toBeTruthy();
  expect(readFileSync(at("data/During.pkg")).length).toBe(2000);
});
