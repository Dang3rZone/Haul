import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { startServer, type Server } from "./server";

// What goes wrong partway through a copy (#51): the task fails and says why, the partial copy goes, and the
// original stays.

type Task = { id: number; state: string; done: number; total: number; error: string | null };

let server: Server | undefined;
let root: string;
const at = (path: string) => join(root, path);

async function start(fileLimit?: number) {
  root = mkdtempSync(join(tmpdir(), "haul-faults-"));
  for (const dir of ["user", "data", "mnt/usb0"]) mkdirSync(at(dir), { recursive: true });
  server = await startServer(root, { HAUL_SLOW_COPY: "20" }, fileLimit);
}

afterEach(async () => {
  await server?.stop();
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

/** A game folder whose big file copies for a while (HAUL_SLOW_COPY), then its small one. */
function game(path: string) {
  mkdirSync(at(`${path}/sce_sys`), { recursive: true });
  writeFileSync(at(`${path}/sce_sys/param.json`), '{ "titleId": "PPSA01234" }');
  writeFileSync(at(`${path}/a-big.bin`), "");
  truncateSync(at(`${path}/a-big.bin`), 64 * 1024 ** 2);
  writeFileSync(at(`${path}/z-last.bin`), Buffer.alloc(1000, 7));
}

async function move(path: string, dest: string): Promise<number> {
  const params = new URLSearchParams({ path: at(path), dest: at(dest) });
  const response = await fetch(`${server!.base}/api/move?${params}`, { method: "POST", headers: { "X-Haul": "1" } });
  expect(response.status).toBe(202);
  return (await response.json()).id;
}

async function task(id: number): Promise<Task> {
  return (await (await fetch(server!.base + "/api/tasks")).json()).tasks.find((t: Task) => t.id === id);
}

async function finished(id: number): Promise<Task> {
  for (let i = 0; i < 400; i++) {
    const t = await task(id);
    if (t.state !== "queued" && t.state !== "running") return t;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`task ${id} did not finish`);
}

const leftovers = () => readdirSync(at("mnt/usb0"));

test("a file deleted from the game while it copies fails the move, removes the partial copy and keeps the rest", async () => {
  await start();
  game("data/Game");
  const id = await move("data/Game", "mnt/usb0");
  for (let i = 0; i < 200 && !(await task(id)).done; i++) await new Promise((r) => setTimeout(r, 10));
  rmSync(at("data/Game/z-last.bin"));
  const t = await finished(id);
  expect(t.state).toBe("failed");
  expect(t.error).toBe("it was moved or deleted meanwhile");
  expect(leftovers()).toEqual([]);
  expect(existsSync(at("data/Game/a-big.bin"))).toBe(true);
});

test("a write that fails partway, like a full drive, fails the move, removes the partial copy and keeps the original", async () => {
  // 8 or 16 MB, as the shell counts in 512 or 1024 byte blocks: well under the 64 MB file.
  await start(16384);
  game("data/Game");
  const t = await finished(await move("data/Game", "mnt/usb0"));
  expect(t.state).toBe("failed");
  // A real full drive says "the drive is full". The size limit fails the write with the system's own text.
  expect(t.error).toBe("File too large");
  expect(t.done).toBeGreaterThan(0);
  expect(t.done).toBeLessThan(t.total);
  expect(leftovers()).toEqual([]);
  expect(existsSync(at("data/Game/a-big.bin")) && existsSync(at("data/Game/z-last.bin"))).toBe(true);
});
