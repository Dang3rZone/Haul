import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { folderTar } from "../../web/src/api";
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

const upload = (dir: string, name: string, data: Buffer, s = server, extra = "") =>
  fetch(`${s.base}/api/files/upload?${query(dir, name, data.length)}${extra}`, { method: "POST", headers: { "X-Haul": "1" }, body: new Uint8Array(data) });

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
/** The console refuses to run a file nobody may execute (#267). */
const runs = (path: string) => (statSync(at(path)).mode & 0o100) !== 0;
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
  expect(runs("mnt/ext1/homebrew/Game.exfat")).toBe(true);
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

// Restore: a tar of one folder, unpacked on the way in (tar=1). The page reads the folder's name from the tar.

const restore = (dir: string, name: string, data: Buffer) => upload(dir, name, data, server, "&tar=1");
const checkRestore = (dir: string, name: string, size: number) => fetch(`${server.base}/api/files/upload?${query(dir, name, size)}&tar=1`);

/** A tar entry: a ustar header (type 0 file, 5 folder, x pax, 2 link), then the data padded to 512 bytes.
 * A path over 100 bytes goes in the ustar prefix. `size` overrides the header's size field. */
function entry(path: string, data: Buffer | string = "", type = "0", size?: number) {
  const body = Buffer.from(data);
  const h = Buffer.alloc(512);
  const cut = path.length > 100 ? path.lastIndexOf("/") : -1;
  h.write(path.slice(cut + 1), 0);
  if (cut >= 0) h.write(path.slice(0, cut), 345);
  h.write(`${(size ?? body.length).toString(8).padStart(11, "0")}\0`, 124);
  h.write(" ".repeat(8), 148);
  h.write(type, 156);
  h.write("ustar\u000000", 257);
  h.write(`${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, "0")}\0`, 148);
  return Buffer.concat([body.length ? Buffer.concat([h, body, Buffer.alloc((512 - (body.length % 512)) % 512)]) : h]);
}
/** A pax header with `len key=value\n` records, where len counts the whole record. */
function pax(records: Record<string, string>) {
  const lines = Object.entries(records).map(([k, v]) => {
    const rest = ` ${k}=${v}\n`;
    let n = rest.length + 1;
    while (String(n).length + rest.length !== n) n++;
    return n + rest;
  });
  return entry("PaxHeader", lines.join(""), "x");
}
const tar = (...entries: Buffer[]) => Buffer.concat([...entries, Buffer.alloc(1024)]);
/** Every path under `dir` with its content (null for a folder). */
function tree(dir: string, base = dir): Record<string, string | null> {
  return Object.fromEntries(
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const path = join(dir, e.name);
      const key = path.slice(base.length + 1);
      return e.isDirectory() ? [[key, null], ...Object.entries(tree(path, base))] : [[key, readFileSync(path, "latin1")]];
    }),
  );
}

test("restore: a folder downloaded from Haul comes back under its own name, long names, empty files and folders included", async () => {
  const long = "a".repeat(150);
  mkdirSync(at(`data/Backup/sce_sys/${long}/empty`), { recursive: true });
  writeFileSync(at("data/Backup/sce_sys/param.json"), '{"titleId":"PPSA00003"}');
  writeFileSync(at(`data/Backup/sce_sys/${long}/${long}.bin`), Buffer.from(Array.from({ length: 3 * MB + 7 }, (_, i) => i % 253)));
  writeFileSync(at("data/Backup/empty.txt"), "");
  const data = Buffer.from(await (await fetch(`${server.base}/api/files/download?path=${encodeURIComponent(at("data/Backup"))}`)).arrayBuffer());
  expect(await (await checkRestore("mnt/ext1/homebrew", "Backup", data.length)).json()).toEqual({});
  const response = await restore("mnt/ext1/homebrew", "Backup", data);
  expect([response.status, await response.json()]).toEqual([201, { path: at("mnt/ext1/homebrew/Backup") }]);
  expect(tree(at("mnt/ext1/homebrew/Backup"))).toEqual(tree(at("data/Backup")));
  expect(temps("mnt/ext1/homebrew")).toEqual([]);
  expect(await taskFor(at("mnt/ext1/homebrew/Backup"))).toMatchObject({ kind: "upload", from: "Backup", state: "done", done: data.length });
});

test("restore: pax size records and ustar prefixes are read", async () => {
  const deep = `Game/${"b".repeat(90)}/${"c".repeat(40)}`;
  const data = tar(entry("Game/", "", "5"), pax({ size: "5", mtime: "1.5" }), entry("Game/a.txt", "hello", "0", 0), entry(`Game/${"b".repeat(90)}`, "", "5"), entry(deep, "", "5"), entry(`${deep}/d.txt`, "deep"));
  expect(await (await restore("data", "Game", data)).json()).toEqual({ path: at("data/Game") });
  expect(tree(at("data/Game"))).toEqual({ "a.txt": "hello", [deep.slice(5).split("/")[0]]: null, [deep.slice(5)]: null, [`${deep.slice(5)}/d.txt`]: "deep" });
});

test("upload folder: the tar the page builds from a picked folder comes in as that folder, under the name asked for, long names, big files and accents included", async () => {
  const long = `${"l".repeat(120)}é`;
  const big = Buffer.from(Array.from({ length: 2 * MB + 3 }, (_, i) => i % 251));
  const picked = (path: string, data: Buffer | string) => Object.defineProperty(new File([new Uint8Array(Buffer.from(data))], "x"), "webkitRelativePath", { value: path });
  const file = folderTar([picked("Tool/eboot.bin", big), picked(`Tool/${long}/a.txt`, "a"), picked("Tool/sce_sys/param.json", "{}"), picked("Tool/empty.txt", "")], "Tool 2");
  const response = await restore("data", "Tool 2", Buffer.from(await file.arrayBuffer()));
  expect([response.status, await response.json()]).toEqual([201, { path: at("data/Tool 2") }]);
  expect(tree(at("data/Tool 2"))).toEqual({ "eboot.bin": big.toString("latin1"), [long]: null, [`${long}/a.txt`]: "a", sce_sys: null, "sce_sys/param.json": "{}", "empty.txt": "" });
  expect(runs("data/Tool 2/eboot.bin")).toBe(true);
});

test("restore is refused before any data: a folder of that name already there, or a name Files wouldn't take", async () => {
  mkdirSync(at("data/TakenGame"));
  expect(await (await checkRestore("data", "TakenGame", 1024)).json()).toEqual({ error: "exists", suggestion: "TakenGame (2)" });
  expect((await checkRestore("data", ".haul-9", 1024)).status).toBe(400);
});

test.each([
  ["not a tar", Buffer.alloc(2048, 1), "not a tar"],
  ["a bad checksum", Buffer.concat([Buffer.from("@"), tar(entry("A/x", "1")).subarray(1)]), "not a tar"],
  ["two folders", tar(entry("A/x", "1"), entry("B/y", "2")), "the tar must hold exactly one folder"],
  ["a file at the top", tar(entry("A", "1")), "the tar must hold exactly one folder"],
  ["a path up and out", tar(entry("A/../../evil", "1")), "the tar holds a path Haul won't restore"],
  ["an absolute path", tar(pax({ path: "/tmp/evil" }), entry("A/x", "1")), "the tar holds a path Haul won't restore"],
  ["a hidden temp's name", tar(entry("A/.haul-7", "1")), "the tar holds a path Haul won't restore"],
  ["a name over 255 bytes", tar(pax({ path: `A/${"n".repeat(256)}` }), entry("A/x", "1")), "the tar holds a path Haul won't restore"],
  ["a link", tar(entry("A/", "", "5"), entry("A/link", "", "2")), "the tar holds something other than files and folders"],
  ["no end", entry("A/x", "1"), "the tar is cut short"],
  ["a file cut short", entry("A/x", Buffer.alloc(2000, 1)).subarray(0, 1500), "the tar is cut short"],
  ["nothing in it", tar(), "the tar is empty"],
])("restore fails cleanly on %s: plain words, nothing left behind", async (_, data, error) => {
  const response = await restore("data", "A", data);
  expect([response.status, await response.json()]).toEqual([500, { error }]);
  expect((await tasks()).filter((t) => t.to === at("data/A")).pop()).toMatchObject({ state: "failed", error });
  expect(temps("data")).toEqual([]);
  expect(existsSync(at("data/A"))).toBe(false);
  expect(existsSync(at("evil"))).toBe(false);
});

test("restore: Keep both restores a tar's one folder under the name asked for, whatever the tar calls it", async () => {
  const response = await restore("data", "Kept (2)", tar(entry("Kept/", "", "5"), entry("Kept/eboot.bin", "new")));
  expect([response.status, await response.json()]).toEqual([201, { path: at("data/Kept (2)") }]);
  expect(tree(at("data/Kept (2)"))).toEqual({ "eboot.bin": "new" });
});

// Replace (#265): a taken name with replace=1. The old copy stays until the new one is complete.

const replace = (dir: string, name: string, data: Buffer, folder = false) => upload(dir, name, data, server, `&replace=1${folder ? "&tar=1" : ""}`);
const hidden = (dir: string) => readdirSync(at(dir)).filter((n) => n.startsWith("."));

test("replace: a file and a folder are swapped in once complete, the old copies are gone and nothing hidden is left", async () => {
  mkdirSync(at("data/swap"));
  writeFileSync(at("data/swap/App.pkg"), "old");
  expect(await (await fetch(`${server.base}/api/files/upload?${query("data/swap", "App.pkg", 3)}&replace=1`)).json()).toEqual({});
  expect([(await replace("data/swap", "App.pkg", Buffer.from("new"))).status, readFileSync(at("data/swap/App.pkg"), "utf8")]).toEqual([201, "new"]);
  mkdirSync(at("data/swap/Tool/old"), { recursive: true });
  writeFileSync(at("data/swap/Tool/old/stale.txt"), "stale");
  const response = await replace("data/swap", "Tool", tar(entry("Tool/", "", "5"), entry("Tool/eboot.bin", "v2")), true);
  expect([response.status, await response.json()]).toEqual([201, { path: at("data/swap/Tool") }]);
  // No merge: the old version's files are gone.
  expect(tree(at("data/swap/Tool"))).toEqual({ "eboot.bin": "v2" });
  expect(hidden("data/swap")).toEqual([]);
  expect(existsSync(at("data/haul/replace"))).toBe(false);
});

test("replace cancelled halfway: the old copy is untouched and the half new one is deleted", async () => {
  mkdirSync(at("data/keep"));
  writeFileSync(at("data/keep/Big.pkg"), "old");
  const req = request(`${server.base}/api/files/upload?${query("data/keep", "Big.pkg", 4 * MB)}&replace=1`, { method: "POST", headers: { "X-Haul": "1", "Content-Length": 4 * MB } });
  const answer = new Promise<number>((done) => req.on("response", (res) => (res.resume(), done(res.statusCode!))));
  req.write(Buffer.alloc(2 * MB, 9));
  const task = await wrote(at("data/keep/Big.pkg"), MB);
  await fetch(`${server.base}/api/tasks/cancel?id=${task.id}`, { method: "POST", headers: { "X-Haul": "1" } });
  req.write(Buffer.alloc(1024, 9));
  await taskFor(at("data/keep/Big.pkg"), true);
  req.end(Buffer.alloc(2 * MB - 1024, 9));
  expect(await answer).toBe(409);
  expect(readFileSync(at("data/keep/Big.pkg"), "utf8")).toBe("old");
  expect(hidden("data/keep")).toEqual([]);
});

test("replace is refused for a game with languages waiting for Confirm, and for the running game", async () => {
  mkdirSync(at("data/shelved/Game"), { recursive: true });
  mkdirSync(at("data/shelved/.Game.languages"));
  expect(await (await fetch(`${server.base}/api/files/upload?${query("data/shelved", "Game", 1)}&tar=1&replace=1`)).json()).toEqual({ error: "confirm or put back the removed languages first" });
  mkdirSync(at("mnt/ext1/homebrew/Playing/sce_sys"), { recursive: true });
  writeFileSync(at("mnt/ext1/homebrew/Playing/sce_sys/param.json"), '{"titleId":"PPSA07778"}');
  other = await startServer(root, { ...env(), HAUL_RUNNING: "PPSA07778" });
  expect(await (await fetch(`${other.base}/api/files/upload?${query("mnt/ext1/homebrew", "Playing", 1)}&tar=1&replace=1`)).json()).toEqual({ error: "close the game first" });
});

test("replace stopped between its renames: the next start puts the old copy back, or deletes it once the new one is in place", async () => {
  const state = (aside: string, dest: string) => writeFileSync(at("data/haul/replace"), `${at(aside)}\0${at(dest)}`);
  mkdirSync(at("data/crash/.replaced.haul-41"), { recursive: true });
  writeFileSync(at("data/crash/.replaced.haul-41/eboot.bin"), "old");
  state("data/crash/.replaced.haul-41", "data/crash/Game");
  other = await startServer(root, env());
  expect(tree(at("data/crash"))).toEqual({ Game: null, "Game/eboot.bin": "old" });
  await other.stop();
  mkdirSync(at("data/crash/.replaced.haul-42"));
  state("data/crash/.replaced.haul-42", "data/crash/Game");
  other = await startServer(root, env());
  expect(tree(at("data/crash"))).toEqual({ Game: null, "Game/eboot.bin": "old" });
  expect(existsSync(at("data/haul/replace"))).toBe(false);
});

test("restore onto FAT32 takes a big tar of small files, but fails at the header of a file over 4 GB", async () => {
  expect(await (await checkRestore("mnt/usb0", "Many", 5 * 1024 ** 3)).json()).toEqual({});
  const response = await restore("mnt/usb0", "Big", tar(pax({ size: String(4 * 1024 ** 3) }), entry("Big/big.bin")));
  expect([response.status, await response.json()]).toEqual([500, { error: "a file in the tar is over 4 GB, which a FAT32 drive can't hold" }]);
  expect(temps("mnt/usb0")).toEqual([]);
});

test("restore: the drive filling up midway fails in plain words and deletes the half folder", async () => {
  other = await startServer(root, { ...env(), HAUL_FAIL_FLUSH: "28" });
  const response = await upload("data", "Full", tar(entry("Full/x", "1")), other, "&tar=1");
  expect([response.status, await response.json()]).toEqual([500, { error: "the drive is full" }]);
  expect(temps("data")).toEqual([]);
  expect(existsSync(at("data/Full"))).toBe(false);
});
