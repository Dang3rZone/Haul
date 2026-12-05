import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;
let root: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-drives-"));
  for (const dir of ["user", "mnt/ext1", "mnt/usb1", "mnt/usb3"]) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, "mnt/usb2"), "not a folder");
  server = await startServer(root);
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("lists the drives that exist, in console order, with their space", async () => {
  const response = await fetch(server.base + "/api/drives");
  expect(response.status).toBe(200);
  const { drives } = await response.json();
  expect(drives.map((d: { id: string; label: string; path: string }) => [d.id, d.label, d.path])).toEqual([
    ["internal", "Internal", join(root, "user")],
    ["m2", "M.2 SSD", join(root, "mnt/ext1")],
    ["usb1", "USB 2", join(root, "mnt/usb1")],
    ["usb3", "USB 4", join(root, "mnt/usb3")],
  ]);
  for (const drive of drives) {
    expect(drive.total).toBeGreaterThan(0);
    expect(drive.free).toBeGreaterThanOrEqual(0);
    expect(drive.free).toBeLessThanOrEqual(drive.total);
  }
});

test("each drive scans its base folder, homebrew/ and etaHEN/games/", async () => {
  const { drives } = await (await fetch(server.base + "/api/drives")).json();
  expect(drives.slice(0, 2).map((d: { roots: string[] }) => d.roots)).toEqual([
    [join(root, "data"), join(root, "data/homebrew"), join(root, "data/etaHEN/games")],
    [join(root, "mnt/ext1"), join(root, "mnt/ext1/homebrew"), join(root, "mnt/ext1/etaHEN/games")],
  ]);
});

test("only GET is allowed", async () => {
  const response = await fetch(server.base + "/api/drives", { method: "DELETE" });
  expect(response.status).toBe(405);
});
