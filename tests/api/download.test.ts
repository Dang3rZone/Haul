import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;
let root: string;

const long = "a".repeat(120);
const at = (path: string) => join(root, path);

function file(path: string, content: string | Buffer = "") {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), content);
}

async function download(path: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${server.base}/api/files/download?${new URLSearchParams({ path: at(path) })}`, { headers });
  return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-download-"));
  file("data/notes ñ.txt", "0123456789");
  file("data/Game/eboot.bin", Buffer.alloc(1000, 7));
  file(`data/Game/${long}/deep.txt`, "deep");
  mkdirSync(at("data/Game/empty"));
  file("data/Big/huge.bin");
  truncateSync(at("data/Big/huge.bin"), 9 * 2 ** 30);
  file("system/thing.bin", "x");
  server = await startServer(root);
});

afterAll(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

test("a file downloads whole, with its name and what a resume needs", async () => {
  const { status, headers, body } = await download("data/notes ñ.txt");
  expect(status).toBe(200);
  expect(body.toString()).toBe("0123456789");
  expect(headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''notes%20%C3%B1.txt");
  expect(headers.get("accept-ranges")).toBe("bytes");
  expect(headers.get("etag")).toMatch(/^"[0-9a-f]{16}"$/);
});

test("ranges pick up where a download stopped", async () => {
  const etag = (await download("data/notes ñ.txt")).headers.get("etag")!;
  const part = async (range: string, extra: Record<string, string> = {}) => {
    const { status, headers, body } = await download("data/notes ñ.txt", { Range: range, ...extra });
    return [status, headers.get("content-range"), body.toString()];
  };
  expect(await part("bytes=2-4")).toEqual([206, "bytes 2-4/10", "234"]);
  expect(await part("bytes=7-")).toEqual([206, "bytes 7-9/10", "789"]);
  expect(await part("bytes=-3")).toEqual([206, "bytes 7-9/10", "789"]);
  expect(await part("bytes=8-50")).toEqual([206, "bytes 8-9/10", "89"]);
  expect(await part("bytes=10-")).toEqual([416, "bytes */10", ""]);
  expect(await part("bytes=7-", { "If-Range": etag })).toEqual([206, "bytes 7-9/10", "789"]);
  expect(await part("bytes=7-", { "If-Range": '"0000000000000000"' })).toEqual([200, null, "0123456789"]);
});

test("a folder downloads as a tar that unpacks into the folder, and any range of it matches", async () => {
  const { status, headers, body } = await download("data/Game");
  expect(status).toBe(200);
  expect(headers.get("content-type")).toBe("application/x-tar");
  expect(headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''Game.tar");
  const out = mkdtempSync(join(tmpdir(), "haul-untar-"));
  writeFileSync(join(out, "Game.tar"), body);
  execFileSync("tar", ["-xf", "Game.tar"], { cwd: out });
  expect(readFileSync(join(out, "Game/eboot.bin"))).toEqual(Buffer.alloc(1000, 7));
  expect(readFileSync(join(out, `Game/${long}/deep.txt`), "utf8")).toBe("deep");
  expect(execFileSync("tar", ["-tf", "Game.tar"], { cwd: out, encoding: "utf8" }).split("\n")).toContain("Game/empty/");
  rmSync(out, { recursive: true, force: true });

  const slice = await download("data/Game", { Range: "bytes=700-2999" });
  expect(slice.status).toBe(206);
  expect(slice.body).toEqual(body.subarray(700, 3000));
});

test("files over 8 GB get a pax size, read by range only", async () => {
  const total = 512 + 1024 + 512 + 9 * 2 ** 30 + 1024;
  const { status, headers, body } = await download("data/Big", { Range: "bytes=0-2047" });
  expect(status).toBe(206);
  expect(headers.get("content-range")).toBe(`bytes 0-2047/${total}`);
  expect(body.toString("latin1")).toContain(`size=${9 * 2 ** 30}\n`);
  const tail = await download("data/Big/huge.bin", { Range: "bytes=-4" });
  expect([tail.status, tail.headers.get("content-range"), tail.body]).toEqual([206, `bytes ${9 * 2 ** 30 - 4}-${9 * 2 ** 30 - 1}/${9 * 2 ** 30}`, Buffer.alloc(4)]);
});

test("folders download only from game drives, and listings say so", async () => {
  const listing = async (path: string) => (await (await fetch(`${server.base}/api/files?${new URLSearchParams({ path: at(path) })}`)).json()).entries;
  const flags = (entries: { name: string; downloadable: boolean }[]) => Object.fromEntries(entries.map((e) => [e.name, e.downloadable]));
  expect(flags(await listing(""))).toEqual({ data: true, system: false });
  expect(flags(await listing("system"))).toEqual({ "thing.bin": true });
  expect(flags(await listing("data"))).toMatchObject({ Game: true, "notes ñ.txt": true });
  expect((await download("system")).status).toBe(403);
  expect((await download("system/thing.bin")).body.toString()).toBe("x");
  expect((await download("data/missing")).status).toBe(404);
});

// Every way a download can end leaves no task and writes nothing on the console.

/** Every path under the console root with its size, to show nothing was written. */
const tree = (): string[] =>
  execFileSync("find", [root, "-printf", "%P %s\n"], { encoding: "utf8" }).split("\n").filter((l) => l && !l.startsWith("data/haul")).sort();
const noTasks = async () => expect((await (await fetch(server.base + "/api/tasks")).json()).tasks).toEqual([]);

test("a cancelled download: the server stops sending, writes nothing and keeps answering", async () => {
  const before = tree();
  const controller = new AbortController();
  const res = await fetch(`${server.base}/api/files/download?${new URLSearchParams({ path: at("data/Big/huge.bin") })}`, { signal: controller.signal });
  const reader = res.body!.getReader();
  await reader.read();
  controller.abort();
  await expect(reader.read()).rejects.toThrow();
  expect((await download("data/notes ñ.txt")).body.toString()).toBe("0123456789");
  expect(tree()).toEqual(before);
  await noTasks();
});

test("a folder tar paused and resumed picks up where it stopped, and starts over if the folder changed", async () => {
  const whole = await download("data/Game");
  const etag = whole.headers.get("etag")!;
  const rest = await download("data/Game", { Range: "bytes=1500-", "If-Range": etag });
  expect([rest.status, rest.body.equals(whole.body.subarray(1500))]).toEqual([206, true]);
  file("data/Game/new.txt", "new");
  const changed = await download("data/Game", { Range: "bytes=1500-", "If-Range": etag });
  expect([changed.status, changed.headers.get("etag") === etag]).toEqual([200, false]);
  rmSync(at("data/Game/new.txt"));
  await noTasks();
});

test("a game being moved can't be downloaded, nor anything inside it or the folder holding it, until the move ends", async () => {
  file("data/homebrew/Moving/sce_sys/param.json", '{"titleId":"PPSA00003"}');
  file("data/homebrew/Moving/eboot.bin", "e");
  file("data/homebrew/Moving/big.bin");
  truncateSync(at("data/homebrew/Moving/big.bin"), 512 * 1024 ** 2);
  mkdirSync(at("mnt/usb0"), { recursive: true });
  mkdirSync(at("user"), { recursive: true });
  const move = new URLSearchParams({ path: at("data/homebrew/Moving"), dest: at("mnt/usb0") });
  const { id } = await (await fetch(`${server.base}/api/move?${move}`, { method: "POST", headers: { "X-Haul": "1" } })).json();
  for (const path of ["data/homebrew/Moving", "data/homebrew/Moving/eboot.bin", "data/homebrew", "mnt/usb0"]) {
    const res = await download(path);
    expect([path, res.status, JSON.parse(res.body.toString())]).toEqual([path, 409, { error: "in use by another task" }]);
  }
  const listing = await (await fetch(`${server.base}/api/files?${new URLSearchParams({ path: at("data/homebrew") })}`)).json();
  expect(listing.entries.find((e: { name: string }) => e.name === "Moving").downloadable).toBe(false);
  expect((await download("data/notes ñ.txt")).status).toBe(200);
  // A copy only reads its source, so that stays downloadable. Its destination doesn't.
  const copy = new URLSearchParams({ path: at("data/notes ñ.txt"), dest: at("mnt/usb0") });
  expect((await fetch(`${server.base}/api/files/copy?${copy}`, { method: "POST", headers: { "X-Haul": "1" } })).status).toBe(202);
  expect((await download("data/notes ñ.txt")).status).toBe(200);
  const notes = await (await fetch(`${server.base}/api/files?${new URLSearchParams({ path: at("data") })}`)).json();
  expect(notes.entries.find((e: { name: string }) => e.name === "notes ñ.txt").downloadable).toBe(true);
  expect((await fetch(`${server.base}/api/tasks/cancel?id=${id}`, { method: "POST", headers: { "X-Haul": "1" } })).status).toBe(200);
  for (let i = 0; i < 200 && (await download("data/homebrew/Moving/eboot.bin")).status !== 200; i++) await new Promise((r) => setTimeout(r, 25));
  expect((await download("data/homebrew/Moving/eboot.bin")).body.toString()).toBe("e");
  rmSync(at("data/homebrew"), { recursive: true });
});

test("the running game downloads like any other, since a download only reads", async () => {
  file("data/homebrew/Playing/sce_sys/param.json", '{"titleId":"PPSA00004"}');
  file("data/homebrew/Playing/eboot.bin", "p");
  const playing = await startServer(root, { HAUL_RUNNING: "PPSA00004" });
  try {
    expect((await (await fetch(playing.base + "/api/running")).json()).titleId).toBe("PPSA00004");
    const res = await fetch(`${playing.base}/api/files/download?${new URLSearchParams({ path: at("data/homebrew/Playing/eboot.bin") })}`);
    expect([res.status, await res.text()]).toEqual([200, "p"]);
  } finally {
    await playing.stop();
    rmSync(at("data/homebrew"), { recursive: true });
  }
});
