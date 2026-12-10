import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

// #50: a same drive rename the system refuses with EXDEV falls back to a copy. A preload shim makes every
// rename fail that way, except the copy's own rename of its .haul- folder into place.
type Task = { id: number; state: string; total: number; error: string | null };
let server: Server;
let root: string;
const at = (path: string) => join(root, path);

function file(path: string, content: string | Buffer = "") {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), content);
}

async function moveAndWait(path: string, dest: string): Promise<Task> {
  const response = await fetch(`${server.base}/api/move?${new URLSearchParams({ path: at(path), dest: at(dest) })}`, { method: "POST", headers: { "X-Haul": "1" } });
  expect(response.status).toBe(202);
  const { id } = await response.json();
  for (let i = 0; i < 200; i++) {
    const task = ((await (await fetch(server.base + "/api/tasks")).json()).tasks as Task[]).find((t) => t.id === id)!;
    if (task.state !== "queued" && task.state !== "running") return task;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`task ${id} did not finish`);
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-exdev-"));
  for (const dir of ["user", "data/homebrew", "mnt/ext1"]) mkdirSync(at(dir), { recursive: true });
  const shim = join(root, "rename.so");
  execFileSync("cc", ["-shared", "-fPIC", "-o", shim, "-x", "c", "-"], {
    input: `#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
int rename(const char *a, const char *b) {
  if(!strstr(a, "/.haul-")) { errno = EXDEV; return -1; }
  return renameat(AT_FDCWD, a, AT_FDCWD, b);
}
`,
  });
  server = await startServer(root, { LD_PRELOAD: shim });
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("a same drive move refused with EXDEV copies with a byte total and deletes the source", async () => {
  const param = '{ "titleId": "PPSA01234" }';
  file("data/homebrew/Game/sce_sys/param.json", param);
  file("data/homebrew/Game/eboot.bin", Buffer.alloc(3000, 7));
  const task = await moveAndWait("data/homebrew/Game", "data");
  expect(task).toMatchObject({ state: "done", error: null, total: 3000 + param.length });
  expect(readFileSync(at("data/Game/eboot.bin"))).toEqual(Buffer.alloc(3000, 7));
  expect(existsSync(at("data/homebrew/Game"))).toBe(false);
});

test("a same drive move refused with EXDEV fails without copying when it doesn't fit", async () => {
  const drive = (await (await fetch(server.base + "/api/drives")).json()).drives.find((d: { id: string }) => d.id === "internal");
  file("data/homebrew/Huge.exfat");
  truncateSync(at("data/homebrew/Huge.exfat"), drive.free + 1024 ** 3);
  expect(await moveAndWait("data/homebrew/Huge.exfat", "data")).toMatchObject({ state: "failed", error: "not enough space" });
  expect(existsSync(at("data/Huge.exfat"))).toBe(false);
  expect(existsSync(at("data/homebrew/Huge.exfat"))).toBe(true);
});
