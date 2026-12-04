import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server | undefined;
let root: string;

afterEach(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

async function moveToUsb(env: Record<string, string>) {
  root = mkdtempSync(join(tmpdir(), "haul-flush-"));
  mkdirSync(join(root, "data/homebrew/Game/sce_sys"), { recursive: true });
  writeFileSync(join(root, "data/homebrew/Game/sce_sys/param.json"), '{"titleId":"PPSA00001"}');
  writeFileSync(join(root, "data/homebrew/Game/eboot.bin"), Buffer.alloc(1000, 1));
  mkdirSync(join(root, "user"));
  mkdirSync(join(root, "mnt/usb0"), { recursive: true });
  server = await startServer(root, env);
  const query = new URLSearchParams({ path: join(root, "data/homebrew/Game"), dest: join(root, "mnt/usb0") });
  expect((await fetch(`${server.base}/api/move?${query}`, { method: "POST", headers: { "X-Haul": "1" } })).status).toBe(202);
  for (let i = 0; i < 100; i++) {
    const { tasks } = await (await fetch(server.base + "/api/tasks")).json();
    if (tasks[0].state !== "queued" && tasks[0].state !== "running") return tasks[0];
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("the move never finished");
}

test("a move between drives deletes the original only after the copy is flushed", async () => {
  expect(await moveToUsb({})).toMatchObject({ state: "done", error: null });
  expect(existsSync(join(root, "mnt/usb0/Game/eboot.bin"))).toBe(true);
  expect(existsSync(join(root, "data/homebrew/Game"))).toBe(false);
});

test("if the copy can't be flushed to disk, the move fails and the original is kept", async () => {
  expect(await moveToUsb({ HAUL_FAIL_FLUSH: "1" })).toMatchObject({ state: "failed" });
  expect(existsSync(join(root, "data/homebrew/Game/eboot.bin"))).toBe(true);
  expect(readdirSync(join(root, "mnt/usb0"))).toEqual([]);
});
