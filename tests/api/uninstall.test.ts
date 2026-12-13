import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { appinfo, registered } from "./appinfo";
import { startServer, type Server } from "./server";

// Clean uninstall (#48): a Games or Reclaim delete of the last copy of a registered game removes its stub
// and appmeta. The Linux build's stand-in for the console's call removes the two folders
// and notes the title ID in HAUL_UNINSTALL.
const ID = "PPSA01234";
let root: string;
let calls: string;
let server: Server;
let loader: HttpServer;
let loaderReply: { status: number; body: unknown };

const at = (path: string) => join(root, path);
function file(path: string, content = "") {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), content);
}
const folderGame = (path: string, titleId = ID) => {
  file(`${path}/eboot.bin`, "x");
  file(`${path}/sce_sys/param.json`, JSON.stringify({ titleId, contentVersion: "01.000.000", localizedParameters: { defaultLanguage: "en-US", "en-US": { titleName: "Game" } } }));
};
const entry = (path: string, title_id = ID, runtime_path = at(`data/cache/${title_id}`)) => ({ path, runtime_path, backport_path: "", title_id, installed: true, mounted: true, source_available: true });
const listing = (...games: unknown[]) => ({ status: 200, body: { status: 0, count: games.length, games } });

async function remove(path: string, uninstall = true) {
  const params = new URLSearchParams(uninstall ? { path, uninstall: "1" } : { path });
  expect((await fetch(`${server.base}/api/files/delete?${params}`, { method: "POST", headers: { "X-Haul": "1" } })).status).toBe(202);
  for (let i = 0; i < 100; i++) {
    const { tasks } = await (await fetch(server.base + "/api/tasks")).json();
    if (!tasks.some((t: { state: string }) => t.state === "queued" || t.state === "running")) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("the delete never finished");
}
const lastUninstallLine = async () => (await (await fetch(server.base + "/api/log")).text()).split("\n").filter((l) => l.includes(" uninstall ")).pop();
const called = () => (existsSync(calls) ? readFileSync(calls, "utf8") : "");

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-clean-"));
  calls = join(root, "calls");
  loader = createServer((req, res) => res.writeHead(loaderReply.status, { "Content-Type": "application/json" }).end(JSON.stringify(loaderReply.body)));
  await new Promise<void>((listening) => loader.listen(0, "127.0.0.1", listening));
  mkdirSync(at("user"));
  server = await startServer(root, { HAUL_LOADER_PORT: String((loader.address() as AddressInfo).port), HAUL_UNINSTALL: calls });
});

afterAll(async () => {
  await server?.stop();
  loader?.close();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  for (const dir of ["data/homebrew", "data/cache", "user/app", "user/appmeta", "calls"]) rmSync(at(dir), { recursive: true, force: true });
  folderGame("data/homebrew/Game");
  file(`user/app/${ID}/sce_sys/param.json`, JSON.stringify({ titleId: ID, applicationCategoryType: 0 }));
  file(`user/app/${ID}/sce_sys/icon0.png`, "png");
  file(`user/appmeta/${ID}/param.json`, "{}");
  file(`data/cache/${ID}/app.img`, "cache");
  loaderReply = listing(entry(at("data/homebrew/Game")));
  appinfo(root, { [ID]: registered(ID), HAUL00001: registered("HAUL00001") });
});

test("the last copy takes its stub and appmeta with it, and a runtime path that still exists is no copy", async () => {
  await remove(at("data/homebrew/Game"));
  expect(called()).toBe(`${ID}\n`);
  for (const gone of ["data/homebrew/Game", `user/app/${ID}`, `user/appmeta/${ID}`]) expect(existsSync(at(gone)), gone).toBe(false);
  expect(existsSync(at(`data/cache/${ID}`))).toBe(true);
  expect(await lastUninstallLine()).toContain(`uninstall ${ID}: app folder removed, appmeta removed`);
});

test("a delete without uninstall, from Files, leaves the registration alone", async () => {
  await remove(at("data/homebrew/Game"), false);
  expect(called()).toBe("");
  expect(existsSync(at(`user/app/${ID}`))).toBe(true);
});

test("no loader answer, no uninstall", async () => {
  loaderReply = { status: 500, body: {} };
  await remove(at("data/homebrew/Game"));
  expect(called()).toBe("");
  expect(existsSync(at(`user/app/${ID}`))).toBe(true);
  expect(await lastUninstallLine()).toContain(`uninstall ${at("data/homebrew/Game")}: skipped, no loader answers`);
});

test("another copy in Haul's listing or the loader's list keeps the registration", async () => {
  folderGame("data/homebrew/Spare");
  await remove(at("data/homebrew/Game"));
  expect(await lastUninstallLine()).toContain(`uninstall ${ID}: skipped, a copy is left`);
  // A copy only the loader lists, outside Haul's scan roots.
  folderGame("data/homebrew/Game");
  file("data/elsewhere/deep/Game.exfat", "img");
  loaderReply = listing(entry(at("data/homebrew/Game")), entry(at("data/elsewhere/deep/Game.exfat")));
  rmSync(at("data/homebrew/Spare"), { recursive: true });
  await remove(at("data/homebrew/Game"));
  expect(called()).toBe("");
  expect(existsSync(at(`user/app/${ID}`))).toBe(true);
});

test("never installs, app tiles or Haul's own tile", async () => {
  file(`user/app/${ID}/app.pkg`, "pkg");
  await remove(at("data/homebrew/Game"));
  expect(await lastUninstallLine()).toContain(`uninstall ${ID}: skipped, it's installed`);

  rmSync(at(`user/app/${ID}/app.pkg`));
  file(`user/app/${ID}/sce_sys/param.json`, JSON.stringify({ titleId: ID, applicationCategoryType: 66048 }));
  folderGame("data/homebrew/Game");
  await remove(at("data/homebrew/Game"));
  expect(await lastUninstallLine()).toContain(`uninstall ${ID}: skipped, it's an app tile`);

  folderGame("data/homebrew/Haul", "HAUL00001");
  loaderReply = listing(entry(at("data/homebrew/Haul"), "HAUL00001"));
  await remove(at("data/homebrew/Haul"));
  expect(await lastUninstallLine()).toContain("uninstall HAUL00001: skipped, Haul's own tile");
  expect(called()).toBe("");
  expect(existsSync(at(`user/app/${ID}`))).toBe(true);
});

test("a title the console lists as installed is never uninstalled, even with no app.pkg Haul can find", async () => {
  // A package installed over a loader's registration, on the M.2 SSD: Haul saw no install, the console's call took it.
  appinfo(root, { [ID]: `/user/appmeta/${ID}` });
  await remove(at("data/homebrew/Game"));
  expect(await lastUninstallLine()).toContain(`uninstall ${ID}: skipped, the console doesn't list it as a loader's game`);
  expect(called()).toBe("");
  expect(existsSync(at(`user/appmeta/${ID}`))).toBe(true);
});

test("no record of the title, or no readable appinfo.db, is never uninstalled", async () => {
  appinfo(root, {});
  await remove(at("data/homebrew/Game"));
  expect(await lastUninstallLine()).toContain(`uninstall ${ID}: skipped, the console doesn't list it as a loader's game`);
  rmSync(at("system_data"), { recursive: true });
  folderGame("data/homebrew/Game");
  await remove(at("data/homebrew/Game"));
  expect(await lastUninstallLine()).toContain(`uninstall ${ID}: skipped, the console doesn't list it as a loader's game`);
  expect(called()).toBe("");
});
