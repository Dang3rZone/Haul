import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

// 1000 nested folders: walks that recurse run out of the threads' small stack on this.
const DEPTH = 1000;
const below = Array(DEPTH).fill("a").join("/");

let server: Server;
let root: string;
const at = (path: string) => join(root, path);
const query = (endpoint: string, path: string) => fetch(`${server.base}${endpoint}?${new URLSearchParams({ path: at(path) })}`);

async function run(action: string, params: Record<string, string>) {
  const res = await fetch(`${server.base}/api/files/${action}?${new URLSearchParams(params)}`, { method: "POST", headers: { "X-Haul": "1" } });
  expect(res.status).toBe(202);
  const { id } = await res.json();
  for (let i = 0; i < 200; i++) {
    const task = (await (await fetch(server.base + "/api/tasks")).json()).tasks.find((t: { id: number }) => t.id === id);
    if (task.state !== "queued" && task.state !== "running") return task;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("task never finished");
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-deep-"));
  mkdirSync(at("user"));
  mkdirSync(at(`data/homebrew/Deep/${below}`), { recursive: true });
  writeFileSync(at(`data/homebrew/Deep/${below}/bottom.bin`), Buffer.alloc(300, 5));
  writeFileSync(at("data/homebrew/Deep/top.bin"), Buffer.alloc(700, 6));
  server = await startServer(root);
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("sizes of a very deep folder", async () => {
  expect(await (await query("/api/size", "data/homebrew/Deep")).json()).toEqual({ size: 1000 });
  expect(await (await query("/api/files/info", "data/homebrew/Deep")).json()).toEqual({ size: 1000, files: 2, game: null });
});

test("downloads a very deep folder", async () => {
  const res = await query("/api/files/download", "data/homebrew/Deep");
  expect(res.status).toBe(200);
  const tar = Buffer.from(await res.arrayBuffer());
  expect(tar.includes(Buffer.alloc(300, 5))).toBe(true);
});

test("copies and deletes a very deep folder", async () => {
  expect(await run("copy", { path: at("data/homebrew/Deep"), dest: at("data"), name: "Copy" })).toMatchObject({ state: "done" });
  expect(readFileSync(at(`data/Copy/${below}/bottom.bin`))).toEqual(Buffer.alloc(300, 5));
  expect(await run("delete", { path: at("data/Copy") })).toMatchObject({ state: "done" });
  expect(existsSync(at("data/Copy"))).toBe(false);
});
