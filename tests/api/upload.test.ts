import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

// Every way an upload can end leaves no .haul- temp behind, and the dock (the task list) says what happened.

type Task = { id: number; kind: string; from: string; to: string; state: string; done: number; total: number; error: string | null };

let server: Server;
let other: Server | undefined;
let root: string;
const at = (path: string) => join(root, path);
const env = () => ({ HAUL_FAT32: at("mnt/usb0"), HAUL_NOTIFY: at("notify.log") });

const query = (dir: string, name: string, size: number) => new URLSearchParams({ path: at(dir), name, size: String(size) });

const check = (dir: string, name: string, size: number, s = server) => fetch(`${s.base}/api/files/upload?${query(dir, name, size)}`);

const upload = (dir: string, name: string, data: Buffer, s = server) =>
  fetch(`${s.base}/api/files/upload?${query(dir, name, data.length)}`, { method: "POST", headers: { "X-Haul": "1" }, body: new Uint8Array(data) });

/** Starts an upload of `size` bytes, sends `data` and leaves the request open, like a browser mid-upload.
 * `answer` resolves with Haul's status and body, or "reset" when the connection closed without one. */
function openUpload(dir: string, name: string, size: number, data: Buffer, s = server) {
  const req = request(`${s.base}/api/files/upload?${query(dir, name, size)}`, { method: "POST", headers: { "X-Haul": "1", "Content-Length": size } });
  const answer = new Promise<[number, unknown] | "reset">((done) => {
    req.on("error", () => done("reset"));
    req.on("response", (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => done([res.statusCode!, JSON.parse(body)]));
    });
  });
  req.write(data);
  return Object.assign(req, { answer });
}

async function tasks(s = server): Promise<Task[]> {
  return (await (await fetch(s.base + "/api/tasks")).json()).tasks;
}

async function until<T>(get: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const value = await get();
    if (value !== undefined) return value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
}

/** The upload task for `path`, once its request reached Haul (and, with `ended`, once it ended). */
const taskFor = (path: string, ended = false, s = server) =>
  until(async () => (await tasks(s)).find((t) => t.to === path && (!ended || t.state !== "running")));
/** Waits until Haul has written `bytes` of the upload to `path`. */
const wrote = (path: string, bytes: number, s = server) => until(async () => (await tasks(s)).find((t) => t.to === path && t.done >= bytes));
const temps = (dir: string) => readdirSync(at(dir)).filter((n) => n.startsWith(".haul-"));
const lastNotification = () => readFileSync(at("notify.log"), "utf8").trim().split("\n").pop();
const MB = 1024 ** 2;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-upload-"));
  for (const dir of ["user/app", "data/backups", "mnt/ext1/homebrew", "mnt/usb0"]) mkdirSync(at(dir), { recursive: true });
  // USB 1 stands in for a FAT32 drive.
  server = await startServer(root, env());
});

afterEach(async () => {
  await other?.stop();
  other = undefined;
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("finished: the file is in place, the temp is gone, the dock says done and the console is told", async () => {
  const data = Buffer.alloc(3 * MB + 5, 7);
  expect(await (await check("mnt/ext1/homebrew", "Game.exfat", data.length)).json()).toEqual({});
  const response = await upload("mnt/ext1/homebrew", "Game.exfat", data);
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ path: at("mnt/ext1/homebrew/Game.exfat") });
  expect(readFileSync(at("mnt/ext1/homebrew/Game.exfat")).equals(data)).toBe(true);
  expect(temps("mnt/ext1/homebrew")).toEqual([]);
  expect(await taskFor(at("mnt/ext1/homebrew/Game.exfat"))).toMatchObject({ kind: "upload", from: "Game.exfat", state: "done", done: data.length, total: data.length });
  expect(lastNotification()).toBe("Haul: Game.exfat uploaded");
});

test("an empty file uploads too", async () => {
  expect((await upload("data", "empty.txt", Buffer.alloc(0))).status).toBe(201);
  expect(readFileSync(at("data/empty.txt")).length).toBe(0);
});

test("refused before any data: a taken name (with a free one), places Files can't change, a full drive and a file FAT32 can't hold", async () => {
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
  expect(temps("data")).toEqual([]);
  expect((await tasks()).filter((t) => t.state === "failed")).toEqual([]);
});

test("cancel in the dock: the half file is deleted, the dock says canceled, the console isn't told, and the sender gets an answer instead of a reset", async () => {
  const req = openUpload("data", "Cancel.pkg", 5 * MB, Buffer.alloc(2 * MB, 3));
  const task = await wrote(at("data/Cancel.pkg"), MB);
  expect(temps("data")).toHaveLength(1);
  expect((await fetch(`${server.base}/api/tasks/cancel?id=${task.id}`, { method: "POST", headers: { "X-Haul": "1" } })).status).toBe(200);
  req.write(Buffer.alloc(1024, 3));
  expect(await taskFor(at("data/Cancel.pkg"), true)).toMatchObject({ state: "canceled", error: null });
  expect(temps("data")).toEqual([]);
  // A reset can make a browser send the whole upload again, so the rest is read and dropped, then answered.
  req.end(Buffer.alloc(3 * MB - 1024, 3));
  expect(await req.answer).toEqual([409, { error: "canceled" }]);
  expect((await tasks()).filter((t) => t.to === at("data/Cancel.pkg")).map((t) => t.state)).toEqual(["canceled"]);
  expect(existsSync(at("data/Cancel.pkg"))).toBe(false);
  expect(lastNotification()).not.toMatch(/Cancel\.pkg/);
});

test("a lost connection (tab closed or reloaded, network cut): the half file is deleted, and a retry starts over as a new task", async () => {
  const data = Buffer.from(Array.from({ length: 3 * MB }, (_, i) => i % 251));
  const req = openUpload("mnt/ext1", "Lost.exfat", data.length, data.subarray(0, 2 * MB));
  const first = await wrote(at("mnt/ext1/Lost.exfat"), MB);
  expect(temps("mnt/ext1")).toHaveLength(1);
  req.destroy();
  expect(await taskFor(at("mnt/ext1/Lost.exfat"), true)).toMatchObject({ state: "failed", error: "the connection was lost" });
  expect(temps("mnt/ext1")).toEqual([]);
  expect(lastNotification()).toBe("Haul: Lost.exfat could not be uploaded: the connection was lost");
  expect(await (await check("mnt/ext1", "Lost.exfat", data.length)).json()).toEqual({});
  expect((await upload("mnt/ext1", "Lost.exfat", data)).status).toBe(201);
  expect(readFileSync(at("mnt/ext1/Lost.exfat")).equals(data)).toBe(true);
  const retry = (await tasks()).filter((t) => t.to === at("mnt/ext1/Lost.exfat"));
  expect(retry.map((t) => [t.id === first.id, t.state])).toEqual([[true, "failed"], [false, "done"]]);
});

test("a cut connection (cable pulled, Wi-Fi gone) is found by TCP keepalive, so the upload can't hold the queue forever", async () => {
  const req = openUpload("data", "Cut.pkg", 4 * MB, Buffer.alloc(MB, 8));
  await taskFor(at("data/Cut.pkg"));
  // /proc/net/tcp: the server's end of the upload (local port, state 01 established) runs the keepalive timer (2).
  const port = Number(new URL(server.base).port).toString(16).toUpperCase().padStart(4, "0");
  const timers = readFileSync("/proc/net/tcp", "utf8").split("\n").map((l) => l.trim().split(/\s+/)).filter((f) => f[1]?.endsWith(`:${port}`) && f[3] === "01").map((f) => f[5].split(":")[0]);
  expect(timers).toContain("02");
  req.destroy();
  await taskFor(at("data/Cut.pkg"), true);
  expect(temps("data")).toEqual([]);
});

test("Haul restarted midway: the next start removes the half file, in a scan root or any other folder", async () => {
  other = await startServer(root, env());
  const reqs = [openUpload("data/backups", "Restart.pkg", 4 * MB, Buffer.alloc(2 * MB, 5), other)];
  await wrote(at("data/backups/Restart.pkg"), MB, other);
  expect(temps("data/backups")).toHaveLength(1);
  await other.stop();
  reqs[0].destroy();
  other = await startServer(root, env());
  expect(temps("data/backups")).toEqual([]);
  reqs.push(openUpload("mnt/ext1/homebrew", "Restart.pkg", 4 * MB, Buffer.alloc(2 * MB, 5), other));
  await wrote(at("mnt/ext1/homebrew/Restart.pkg"), MB, other);
  await other.stop();
  reqs[1].destroy();
  other = await startServer(root, env());
  expect(temps("mnt/ext1/homebrew")).toEqual([]);
});

test("the same file from two tabs, or anything during a move: one task at a time, the other is refused and the first finishes", async () => {
  const req = openUpload("data", "Twice.pkg", 2000, Buffer.alloc(1000, 4));
  await taskFor(at("data/Twice.pkg"));
  expect(await (await check("data", "Twice.pkg", 2000)).json()).toEqual({ error: "wait for the running task" });
  expect((await upload("data", "Twice.pkg", Buffer.alloc(2000, 4))).status).toBe(409);
  req.end(Buffer.alloc(1000, 4));
  expect(await taskFor(at("data/Twice.pkg"), true)).toMatchObject({ state: "done" });
  expect(readFileSync(at("data/Twice.pkg")).length).toBe(2000);
  expect(temps("data")).toEqual([]);

  mkdirSync(at("data/Moving/sce_sys"), { recursive: true });
  writeFileSync(at("data/Moving/sce_sys/param.json"), '{"titleId":"PPSA00002"}');
  writeFileSync(at("data/Moving/big.bin"), Buffer.alloc(64 * MB, 1));
  const move = new URLSearchParams({ path: at("data/Moving"), dest: at("mnt/ext1") });
  expect((await fetch(`${server.base}/api/move?${move}`, { method: "POST", headers: { "X-Haul": "1" } })).status).toBe(202);
  expect(await (await check("data", "During.pkg", 1)).json()).toEqual({ error: "wait for the running task" });
  await until(async () => ((await tasks()).some((t) => t.state === "running" || t.state === "queued") ? undefined : true));
});

test("a task queued during an upload waits for it to end", async () => {
  writeFileSync(at("data/Wait.pkg"), "w");
  const req = openUpload("data", "During.pkg", 2000, Buffer.alloc(1000, 4));
  await taskFor(at("data/During.pkg"));
  const params = new URLSearchParams({ path: at("data/Wait.pkg"), dest: at("mnt/ext1") });
  const copy = await (await fetch(`${server.base}/api/files/copy?${params}`, { method: "POST", headers: { "X-Haul": "1" } })).json();
  await new Promise((r) => setTimeout(r, 200));
  expect((await tasks()).find((t) => t.id === copy.id)).toMatchObject({ state: "queued" });
  req.end(Buffer.alloc(1000, 4));
  expect(await until(async () => (await tasks()).find((t) => t.id === copy.id && t.state === "done"))).toBeTruthy();
  expect(readFileSync(at("data/During.pkg")).length).toBe(2000);
});

test("the drive filling up midway: the upload fails in plain words and the half file is deleted", async () => {
  other = await startServer(root, { ...env(), HAUL_FAIL_FLUSH: "28" });
  const response = await upload("data", "Full.pkg", Buffer.alloc(2 * MB, 6), other);
  expect([response.status, await response.json()]).toEqual([500, { error: "the drive is full" }]);
  expect(await taskFor(at("data/Full.pkg"), true, other)).toMatchObject({ state: "failed", error: "the drive is full" });
  expect(temps("data")).toEqual([]);
  expect(existsSync(at("data/Full.pkg"))).toBe(false);
});

test("into the running game's folder is refused, into a folder that only holds it is fine", async () => {
  mkdirSync(at("mnt/ext1/homebrew/Running/sce_sys"), { recursive: true });
  writeFileSync(at("mnt/ext1/homebrew/Running/sce_sys/param.json"), '{"titleId":"PPSA07777"}');
  other = await startServer(root, { ...env(), HAUL_RUNNING: "PPSA07777" });
  expect(await (await check("mnt/ext1/homebrew/Running", "extra.bin", 1, other)).json()).toEqual({ error: "close the game first" });
  expect(await (await check("mnt/ext1/homebrew", "Beside.pkg", 1, other)).json()).toEqual({});
});
