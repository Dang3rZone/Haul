import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;
let root: string;
const temp = () => join(root, "mnt/usb0/games/sub/.haul-9");

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-leftbehind-"));
  mkdirSync(join(root, "user"));
  mkdirSync(join(root, "data/Game"), { recursive: true });
  writeFileSync(join(root, "data/Game/a.bin"), "a");
  writeFileSync(join(root, "data/Game/stuck.bin"), "b");
  // A hidden copy listed in the temp file, outside the scan roots, so only the list's own cleanup removes it.
  mkdirSync(temp(), { recursive: true });
  mkdirSync(join(root, "data/haul"), { recursive: true });
  writeFileSync(join(root, "data/haul/temp"), temp());
  // On the console access() fails for paths under user/ while lstat works (#48), and stuck.bin can't be deleted.
  const shim = join(root, "shim.so");
  execFileSync("cc", ["-shared", "-fPIC", "-o", shim, "-x", "c", "-"], {
    input: [
      "#include <errno.h>",
      "#include <string.h>",
      "int access(const char *p, int m) { (void)p; (void)m; errno = EACCES; return -1; }",
      "int unlink(const char *p) { extern int unlinkat(int, const char *, int);",
      '  if(strstr(p, "stuck.bin")) { errno = EPERM; return -1; } return unlinkat(-100, p, 0); }',
    ].join("\n"),
  });
  server = await startServer(root, { LD_PRELOAD: shim });
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("a delete that leaves files behind says so, even where access() fails", async () => {
  const params = new URLSearchParams({ path: join(root, "data/Game") });
  expect((await fetch(`${server.base}/api/files/delete?${params}`, { method: "POST", headers: { "X-Haul": "1" } })).status).toBe(202);
  let task: { state: string; error: string | null } | undefined;
  for (let i = 0; i < 100 && (!task || task.state === "queued" || task.state === "running"); i++) {
    await new Promise((r) => setTimeout(r, 50));
    task = (await (await fetch(server.base + "/api/tasks")).json()).tasks[0];
  }
  expect(task).toMatchObject({ state: "done", error: "could not be fully deleted" });
  expect(existsSync(join(root, "data/Game/stuck.bin"))).toBe(true);
});

test("an interrupted copy listed in the temp file is cleaned at start, even where access() fails", () => {
  expect(existsSync(temp())).toBe(false);
});
