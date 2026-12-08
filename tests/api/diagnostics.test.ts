import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;
let root: string;
const at = (path: string) => join(root, path);
const diagnostics = async () => (await fetch(server.base + "/api/diagnostics")).text();

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-diagnostics-"));
  for (const dir of ["user", "data/haul", "mnt/usb0"]) mkdirSync(at(dir), { recursive: true });
  // A full log from earlier runs: the next line starts a new one.
  writeFileSync(at("data/haul/log"), "old line\n".repeat(30000));
  // A free port with nothing on it: no loader is running.
  const probe = createServer();
  await new Promise<void>((listening) => probe.listen(0, "127.0.0.1", listening));
  const port = (probe.address() as { port: number }).port;
  await new Promise((closed) => probe.close(closed));
  server = await startServer(root, { HAUL_LOADER_PORT: String(port) });
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("a full log moves to log.1 and the start goes into a new one", () => {
  expect(readFileSync(at("data/haul/log.1"), "utf8").startsWith("old line\n")).toBe(true);
  expect(readFileSync(at("data/haul/log"), "utf8")).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d Haul .+ started on port \d+\n$/);
});

test("every finished task is logged", async () => {
  writeFileSync(at("data/Game.exfat"), "x");
  const res = await fetch(`${server.base}/api/move?${new URLSearchParams({ path: at("data/Game.exfat"), dest: at("mnt/usb0") })}`, { method: "POST", headers: { "X-Haul": "1" } });
  expect(res.status).toBe(202);
  for (let i = 0; i < 100 && existsSync(at("data/Game.exfat")); i++) await new Promise((r) => setTimeout(r, 25));
  await new Promise((r) => setTimeout(r, 50));
  expect(readFileSync(at("data/haul/log"), "utf8")).toContain(`move ${at("data/Game.exfat")} -> ${at("mnt/usb0/Game.exfat")}: done\n`);
});

test("refused actions are logged with their reason, GETs are not", async () => {
  const post = (route: string, args: Record<string, string>) =>
    fetch(`${server.base}${route}?${new URLSearchParams(args)}`, { method: "POST", headers: { "X-Haul": "1" } });
  const usb = (await (await fetch(server.base + "/api/drives")).json()).drives.find((d: { id: string }) => d.id === "usb0");
  writeFileSync(at("data/Huge.exfat"), "");
  truncateSync(at("data/Huge.exfat"), usb.free + 1024 ** 3);
  expect((await post("/api/move", { path: at("data/Huge.exfat"), dest: at("mnt/usb0") })).status).toBe(507);
  rmSync(at("data/Huge.exfat"));
  mkdirSync(at("data/A"));
  mkdirSync(at("data/B"));
  expect((await post("/api/files/rename", { path: at("data/A"), name: "B" })).status).toBe(409);
  const log = readFileSync(at("data/haul/log"), "utf8");
  expect(log).toMatch(new RegExp(`refused ${at("data/Huge.exfat")} -> ${at("mnt/usb0")}: not enough space, need \\d+ bytes, \\d+ free\\n`));
  expect(log).toContain(`refused ${at("data/A")}: exists\n`);
  expect((await fetch(`${server.base}/api/files?${new URLSearchParams({ path: at("data/missing") })}`)).status).toBe(404);
  expect(readFileSync(at("data/haul/log"), "utf8")).toBe(log);
});

test("new folders and renames are logged", async () => {
  const post = (route: string, args: Record<string, string>) =>
    fetch(`${server.base}${route}?${new URLSearchParams(args)}`, { method: "POST", headers: { "X-Haul": "1" } });
  expect((await post("/api/files/mkdir", { path: at("data"), name: "New" })).status).toBe(201);
  expect((await post("/api/files/rename", { path: at("data/New"), name: "Renamed" })).status).toBe(200);
  const log = readFileSync(at("data/haul/log"), "utf8");
  expect(log).toContain(`new folder ${at("data/New")}: done\n`);
  expect(log).toContain(`rename ${at("data/New")} -> ${at("data/Renamed")}: done\n`);
});

test("the report has the version, firmware, loader, drives and the log's last 50 lines", async () => {
  appendFileSync(at("data/haul/log"), Array.from({ length: 70 }, (_, i) => `line ${i}\n`).join(""));
  const res = await fetch(server.base + "/api/diagnostics");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  const text = await res.text();
  expect(text).toMatch(/^Haul .+\nFirmware: Linux build\nLoader: not answering\nDrives:\n  Internal .+ GB free of .+ GB, 0x[0-9a-f]+\n  USB 1 /);
  // Asking the loader for the report logs its answer, the first time.
  expect(text).toMatch(/Log, last 50 lines:\nline 21\n[\s\S]*line 69\n\d{4}-\d\d-\d\d \d\d:\d\d:\d\d loader: not answering\n$/);
  expect(text).not.toContain("line 20\n");
});

test("with no log yet the report says so", async () => {
  rmSync(at("data/haul/log"));
  expect(await diagnostics()).toContain("Log, last 50 lines:\n(empty)\n");
});
