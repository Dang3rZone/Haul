import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let root: string;
let running: Server | undefined;

const post = (s: Server, path: string) => fetch(s.base + path, { method: "POST", headers: { "X-Haul": "1" } });
const answers = (s: Server) => fetch(s.base + "/api/version").then(() => true, () => false);

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "haul-quit-"));
  for (const dir of ["user", "data", "mnt/usb0"]) mkdirSync(join(root, dir), { recursive: true });
});

afterAll(async () => {
  await running?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("quit answers, then Haul stops", async () => {
  // Not stopped after: it has already exited.
  const server = await startServer(root);
  const res = await post(server, "/api/quit");
  expect(res.status).toBe(200);
  expect(await answers(server)).toBe(true);
  await expect.poll(() => answers(server), { timeout: 4000 }).toBe(false);
});

test("a running task is refused with why, and Haul keeps running", async () => {
  const server = (running = await startServer(root, { HAUL_SLOW_COPY: "20" }));
  writeFileSync(join(root, "data/Big.exfat"), "");
  truncateSync(join(root, "data/Big.exfat"), 512 * 1024 ** 2);
  const params = new URLSearchParams({ path: join(root, "data/Big.exfat"), dest: join(root, "mnt/usb0") });
  const task = await (await post(server, `/api/move?${params}`)).json();
  try {
    const res = await post(server, "/api/quit");
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("wait for the tasks to finish, then quit");
    await new Promise((r) => setTimeout(r, 1500));
    expect(await answers(server)).toBe(true);
  } finally {
    await post(server, `/api/tasks/cancel?id=${task.id}`);
  }
});
