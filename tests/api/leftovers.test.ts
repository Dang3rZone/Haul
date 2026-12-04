import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server | undefined;
let root: string;

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("hidden copies left by an interrupted move are removed when Haul starts, and nothing else", async () => {
  root = mkdtempSync(join(tmpdir(), "haul-leftovers-"));
  const file = (path: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), "x");
  };
  mkdirSync(join(root, "user"));
  mkdirSync(join(root, "data/haul"), { recursive: true });
  file("data/.haul-Half Copied/eboot.bin");
  file("data/homebrew/.haul-Game/sce_sys/param.json");
  file("mnt/usb0/.haul-Image.exfat");
  file("mnt/usb0/homebrew/.haul-Other/a/b.bin");
  file("data/homebrew/Game/eboot.bin");
  file("data/homebrew/.hidden/keep.txt");
  file("data/homebrew/Game/.haul-inside/keep.bin");
  file("data/other/.haul-not-a-root/keep.bin");
  file("data/Backups/.haul-Listed/a.bin");
  writeFileSync(join(root, "data/haul/temp"), join(root, "data/Backups/.haul-Listed"));

  server = await startServer(root);
  for (const gone of ["data/Backups/.haul-Listed", "data/haul/temp", "data/.haul-Half Copied", "data/homebrew/.haul-Game", "mnt/usb0/.haul-Image.exfat", "mnt/usb0/homebrew/.haul-Other"]) {
    expect(existsSync(join(root, gone)), gone).toBe(false);
  }
  for (const kept of ["data/homebrew/Game/eboot.bin", "data/homebrew/.hidden/keep.txt", "data/homebrew/Game/.haul-inside/keep.bin", "data/other/.haul-not-a-root/keep.bin"]) {
    expect(existsSync(join(root, kept)), kept).toBe(true);
  }
});

test("a listed path that isn't a hidden copy is never removed", async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), "haul-leftovers-"));
  mkdirSync(join(root, "user"));
  mkdirSync(join(root, "data/haul"), { recursive: true });
  mkdirSync(join(root, "data/Keep"));
  writeFileSync(join(root, "data/haul/temp"), join(root, "data/Keep"));
  server = await startServer(root);
  expect(existsSync(join(root, "data/Keep"))).toBe(true);
});
