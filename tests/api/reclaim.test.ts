import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { appinfo, registered } from "./appinfo";
import { startServer, type Server } from "./server";

// Leftovers in Reclaim (#48): registrations whose game is gone, empty app folders and orphan appmeta.
const GONE = "PPSA01234";
const RUNNING = "PPSA09999";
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
const entry = (path: string, title_id: string, source_available: boolean) => ({ path, runtime_path: "", title_id, installed: true, mounted: true, source_available });
const listing = (...games: unknown[]) => ({ status: 200, body: { status: 0, count: games.length, games } });
const stub = (id: string, category = 0) => {
  file(`user/app/${id}/sce_sys/param.json`, JSON.stringify({ titleId: id, applicationCategoryType: category }));
  file(`user/app/${id}/sce_sys/icon0.png`, "png");
};
const appmeta = (id: string, name = "Game", drive = "") =>
  file(`${drive}user/appmeta/${id}/param.json`, JSON.stringify({ titleId: id, localizedParameters: { defaultLanguage: "en-US", "en-US": { titleName: name } } }));

type Leftover = { titleId: string; name: string; drive: string; kind: string; size: number };
const leftovers = async (): Promise<Leftover[]> => (await (await fetch(server.base + "/api/leftovers")).json()).leftovers;
const clean = (id: string) => fetch(`${server.base}/api/leftovers/clean?id=${id}`, { method: "POST", headers: { "X-Haul": "1" } });
const called = () => (existsSync(calls) ? readFileSync(calls, "utf8") : "");

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-reclaim-"));
  calls = join(root, "calls");
  loader = createServer((req, res) => res.writeHead(loaderReply.status, { "Content-Type": "application/json" }).end(JSON.stringify(loaderReply.body)));
  await new Promise<void>((listening) => loader.listen(0, "127.0.0.1", listening));
  // On the console access() fails for paths under user/ while lstat works: the first console test removed nothing.
  const shim = join(root, "access.so");
  execFileSync("cc", ["-shared", "-fPIC", "-o", shim, "-x", "c", "-"], {
    input: '#include <errno.h>\n#include <string.h>\nint access(const char *p, int m) { (void)p; (void)m; errno = EACCES; return -1; }\n',
  });
  server = await startServer(root, { HAUL_LOADER_PORT: String((loader.address() as AddressInfo).port), HAUL_UNINSTALL: calls, HAUL_RUNNING: RUNNING, LD_PRELOAD: shim });
});

afterAll(async () => {
  await server?.stop();
  loader?.close();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  for (const dir of ["data", "user", "mnt", "calls"]) rmSync(at(dir), { recursive: true, force: true });
  mkdirSync(at("data"));
  mkdirSync(at("user/app"), { recursive: true });
  // A registered game whose .pkg is gone: its stub and appmeta stay.
  stub(GONE);
  appmeta(GONE, "Gone Game");
  loaderReply = listing(entry(at("data/homebrew/Gone.pkg"), GONE, false));
  appinfo(root, { [GONE]: registered(GONE) });
});

test("a registration whose game is gone is listed with its name and size, and cleaned by the uninstall call", async () => {
  expect(await leftovers()).toEqual([{ titleId: GONE, name: "Gone Game", drive: "internal", kind: "registration", size: expect.any(Number) }]);
  expect((await leftovers())[0].size).toBeGreaterThan(3);
  expect((await clean(GONE)).status).toBe(200);
  expect(called()).toBe(`${GONE}\n`);
  for (const gone of [`user/app/${GONE}`, `user/appmeta/${GONE}`]) expect(existsSync(at(gone)), gone).toBe(false);
  expect(await leftovers()).toEqual([]);
});

test("a registration with a copy left, or whose game is still there, is not a leftover", async () => {
  file("data/homebrew/Spare/eboot.bin", "x");
  file("data/homebrew/Spare/sce_sys/param.json", JSON.stringify({ titleId: GONE, localizedParameters: { defaultLanguage: "en-US", "en-US": { titleName: "Spare" } } }));
  expect(await leftovers()).toEqual([]);
  expect((await clean(GONE)).status).toBe(409);
  rmSync(at("data/homebrew/Spare"), { recursive: true });
  loaderReply = listing(entry(at("data/homebrew/Gone.pkg"), GONE, true));
  expect(await leftovers()).toEqual([]);
  expect((await clean(GONE)).status).toBe(409);
  expect(called()).toBe("");
});

test("empty app folders and orphan appmeta are listed, nothing a title still uses is", async () => {
  loaderReply = { status: 500, body: {} };
  mkdirSync(at("user/app/CUSA00038"));
  appmeta("CHTR09999", "Old Tile");
  // Empty on the M.2 for a game installed on internal storage.
  mkdirSync(at("mnt/ext1/user/app/PPSA20800"), { recursive: true });
  file("user/app/PPSA20800/app.pkg", "pkg");
  appmeta("PPSA20800");
  stub("PPSA00001", 65536);
  appmeta("PPSA00001");
  stub("HAUL00001", 65536);
  appmeta("NPXS40000");
  appmeta(RUNNING);
  mkdirSync(at("user/appmeta/addcont"));
  const found = await leftovers();
  expect(found.map((l) => l.titleId).sort()).toEqual(["CHTR09999", "CUSA00038"]);
  expect(found.find((l) => l.titleId === "CUSA00038")).toEqual({ titleId: "CUSA00038", name: "", drive: "internal", kind: "folders", size: 0 });
  expect(found.find((l) => l.titleId === "CHTR09999")).toMatchObject({ name: "Old Tile", kind: "folders", size: expect.any(Number) });
  expect(found.find((l) => l.titleId === "CHTR09999")!.size).toBeGreaterThan(0);
  // No loader answers, so the stub of the gone game stays.
  expect((await clean(GONE)).status).toBe(409);
  expect((await clean("PPSA20800")).status).toBe(409);
  expect((await clean(RUNNING)).status).toBe(409);
  expect(existsSync(at("mnt/ext1/user/app/PPSA20800"))).toBe(true);
});

test("an empty app folder and its appmeta go in one press, without the uninstall call", async () => {
  mkdirSync(at("mnt/ext1/user/app/CUSA00038"), { recursive: true });
  mkdirSync(at("user/app/CUSA00038"));
  appmeta("CUSA00038", "Resogun");
  expect((await leftovers()).find((l) => l.titleId === "CUSA00038")).toMatchObject({ name: "Resogun", drive: "internal", kind: "folders" });
  expect((await clean("CUSA00038")).status).toBe(200);
  for (const gone of ["mnt/ext1/user/app/CUSA00038", "user/app/CUSA00038", "user/appmeta/CUSA00038"]) expect(existsSync(at(gone)), gone).toBe(false);
  expect(called()).toBe("");
  expect((await fetch(server.base + "/api/log").then((r) => r.text())).split("\n").filter((l) => l.includes("leftover CUSA00038")).pop()).toContain("removed");
});

test("a folder with anything inside is never a leftover", async () => {
  file("user/app/CUSA00038/keep.txt", "x");
  appmeta("CUSA00038");
  expect((await leftovers()).map((l) => l.titleId)).toEqual([GONE]);
  expect((await clean("CUSA00038")).status).toBe(409);
  expect(existsSync(at("user/app/CUSA00038/keep.txt"))).toBe(true);
});
