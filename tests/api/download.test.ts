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
