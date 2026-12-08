import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;
let root: string;
const at = (path: string) => join(root, path);
const get = async (route: string) => (await fetch(server.base + route)).text();
/** The console log's text without its stamps, after checking every line has one. */
const klog = async () => {
  const lines = (await get("/api/klog")).split("\n").slice(0, -1);
  for (const line of lines) expect(line).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d ./);
  return lines.map((line) => line.slice(20));
};
const lines = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix} ${i}\n`).join("");

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-klog-"));
  mkdirSync(at("data/haul"), { recursive: true });
  writeFileSync(at("data/haul/log.1"), "2026-12-01 10:00:00 older line\n");
  server = await startServer(root, { HAUL_KLOG: at("msgbuf") });
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("the console log keeps each new line once, stamped, and says where lines may be missing", async () => {
  expect(await klog()).toEqual([]);
  // A full ring starts midway through a line, and its last line may still be being written. NULs end lines and
  // empty lines are skipped.
  const boot = "ot line\n" + lines("boot", 1000) + "same\n\0same\n\naccount mail@example.com\n";
  writeFileSync(at("msgbuf"), boot + "half");
  const first = ["boot 0", ...lines("boot", 1000).split("\n").slice(1, -1), "same", "same", "account mail@example.com"];
  expect(await klog()).toEqual(first);
  // Nothing new: nothing added.
  expect(await klog()).toEqual(first);
  // The ring moves on: old text drops off the front, repeated lines come again and the half line ends.
  writeFileSync(at("msgbuf"), (boot + "half done\nsame\nsame\n").slice(3000) + "next");
  expect(await klog()).toEqual([...first, "half done", "same", "same"]);
  // More than the ring holds went by: the tail is gone.
  writeFileSync(at("msgbuf"), "ther 0\n" + lines("other", 3));
  expect(await klog()).toEqual([...first, "half done", "same", "same", "console lines may be missing here", "other 0", "other 1", "other 2"]);
});

test("bug reports never include console lines", async () => {
  const report = await get("/api/diagnostics");
  expect(report).toContain("Log, last 50 lines:");
  expect(report).not.toContain("mail@example.com");
  expect(report).not.toContain("boot 0");
});

test("the console log keeps its newest 1 MB, cut at a line", async () => {
  for (let round = 0; round < 6; round++) {
    writeFileSync(at("msgbuf"), "x\n" + lines(`round ${round} line`.padEnd(100, "."), 2000));
    await get("/api/klog");
  }
  const text = await get("/api/klog");
  expect(text.length).toBeLessThanOrEqual(1024 * 1024);
  expect(text.length).toBeGreaterThan(900 * 1024);
  expect(text).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /);
  expect(text).not.toContain("round 0 line");
  expect(text.endsWith(`round 5 line${".".repeat(88)} 1999\n`)).toBe(true);
});

test("a ring of one repeated line that only moved adds nothing", async () => {
  const ring = "x\n" + "same\n".repeat(2000);
  writeFileSync(at("msgbuf"), ring);
  const before = await get("/api/klog");
  writeFileSync(at("msgbuf"), ring.slice(1000));
  expect(await get("/api/klog")).toBe(before);
});

test("all of Haul's log, the older file first", async () => {
  expect(await get("/api/log")).toMatch(/^2026-12-01 10:00:00 older line\n\d{4}-\d\d-\d\d \d\d:\d\d:\d\d Haul .+ started on port \d+\n$/);
});
