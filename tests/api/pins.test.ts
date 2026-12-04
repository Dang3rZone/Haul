import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;
let root: string;
const at = (path: string) => join(root, path);

const pins = async () => (await (await fetch(`${server.base}/api/pins`)).json()).pins;
const change = async (action: "add" | "remove", path: string) => {
  const res = await fetch(`${server.base}/api/pins/${action}?path=${encodeURIComponent(path)}`, { method: "POST", headers: { "X-Haul": "1" } });
  return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-pins-"));
  for (const folder of ["user", "data/homebrew", "mnt/usb0/games", "mnt/usb0/user/app", "system"]) mkdirSync(at(folder), { recursive: true });
  server = await startServer(root);
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("pins are kept on the console, one path per line, and every browser gets the same list", async () => {
  expect(await pins()).toEqual([]);
  expect(await change("add", at("data/homebrew"))).toEqual({ status: 200, body: { pins: [{ path: at("data/homebrew"), missing: false }] } });
  expect((await change("add", at("mnt/usb0"))).status).toBe(200);
  expect(readFileSync(at("data/haul/pins"), "utf8")).toBe(`${at("data/homebrew")}\n${at("mnt/usb0")}\n`);
  expect((await pins()).map((p: { path: string }) => p.path)).toEqual([at("data/homebrew"), at("mnt/usb0")]);
});

test("only folders where Files may paste can be pinned, and only once", async () => {
  expect((await change("add", at("system"))).status).toBe(403);
  expect((await change("add", at("mnt/usb0/user/app"))).status).toBe(403);
  expect((await change("add", at("data/nowhere"))).status).toBe(404);
  expect(await change("add", at("data/homebrew"))).toEqual({ status: 409, body: { error: "already pinned" } });
});

test("a pinned folder that's gone shows as missing and can still be unpinned", async () => {
  expect((await change("add", at("mnt/usb0/games"))).status).toBe(200);
  rmSync(at("mnt/usb0/games"), { recursive: true });
  expect((await pins()).find((p: { path: string }) => p.path === at("mnt/usb0/games"))).toEqual({ path: at("mnt/usb0/games"), missing: true });
  const removed = await change("remove", at("mnt/usb0/games"));
  expect(removed.status).toBe(200);
  expect(removed.body.pins.map((p: { path: string }) => p.path)).toEqual([at("data/homebrew"), at("mnt/usb0")]);
  expect((await change("remove", at("mnt/usb0/games"))).status).toBe(404);
});
