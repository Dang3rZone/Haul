import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";
import { fpkg, pkg, sfo } from "./sfo";

// Real icons are a few hundred KB; a big one makes sure the whole file is sent.
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(600 * 1024, 7)]);

const journeyUpdate = sfo({ APP_VER: "01.01", CATEGORY: "gp", TITLE: "Journey", TITLE_ID: "CUSA00694" });

let server: Server;
let root: string;
// A stand-in for the console's game loader, which counts how often it's asked.
let loaderGames: { path: string; title_id?: string; mounted?: boolean }[] = [];
let loaderCalls = 0;
let loader: HttpServer;
let withLoader: Server;

function file(path: string, content: string | Buffer = "") {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function param(titleId: string, names: Record<string, string>, defaultLanguage = "en-US") {
  const localized = Object.entries(names).map(([lang, name]) => `"${lang}" : { "titleName" : "${name}" }`);
  return `{ "localizedParameters" : { ${localized.join(", ")}, "defaultLanguage" : "${defaultLanguage}" }, "titleId" : "${titleId}" }`;
}

const get = (path: string) => fetch(server.base + path);
const query = (endpoint: string, path: string) => get(`${endpoint}?path=${encodeURIComponent(path)}`);

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-games-"));
  mkdirSync(join(root, "user"));
  file("data/PPSA01234/sce_sys/param.json", param("PPSA01234", { "ja-JP": "ゲーム", "en-US": "Caf\\u00e9 Racer" }));
  file("data/PPSA01234/sce_sys/icon0.png", PNG);
  file("data/PPSA01234/eboot.bin", Buffer.alloc(1000));
  file("data/PPSA01234/data/pak.bin", Buffer.alloc(500));
  file("data/PPSA01234/ampr_zstd.index");
  file("data/PPSA01234/ampr_assets.index");
  file("data/homebrew/Tool/ampr_assets.index");
  file("data/notagame/readme.txt", "hi");
  file("data/homebrew/Tool/sce_sys/param.json", '{ "titleId": "TOOL00001", "contentVersion": "01.500.300" }');
  file("data/homebrew/payload.elf", Buffer.alloc(77));
  file("data/homebrew/CUSA00900/sce_sys/param.sfo", sfo({ TITLE: "Bloodborne™", TITLE_00: "ブラッドボーン", TITLE_ID: "CUSA00900", APP_VER: "01.09" }));
  file("mnt/ext1/[Game]-[PPSA05555].exfat", Buffer.alloc(2048));
  file("mnt/ext1/.hidden.exfat", "x");
  file("mnt/ext1/notes.txt", "x");
  file("mnt/usb0/homebrew/PPSA06666.ffpfs", Buffer.alloc(20));
  file("mnt/usb0/homebrew/PPSA07777.FFPKG", Buffer.alloc(10));
  // Packages: the title ID comes from the header's content ID, else the file name.
  // PS5 packages keep param.json and icon0.png as plain entries, readers skip encrypted copies.
  const astro = [
    { id: 0x2000, flags: 0x80000000, data: Buffer.alloc(16, 0xee) },
    { id: 0x2000, data: '{\r\n  "contentVersion": "01.600.000",\r\n  "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "ASTRO BOT" } }\r\n}' },
    { id: 0x1200, data: PNG },
  ];
  const journeyDlc = sfo({ APP_VER: "01.02", TITLE: "Journey Soundtrack", TITLE_ID: "CUSA00694" });
  file("mnt/usb0/Astro.pkg", fpkg("EP9000-PPSA01111_00-ASTROBOT00000000", 0x1a, true, astro));
  file("mnt/usb0/Journey DLC.pkg", fpkg("UP9000-CUSA00694_00-JOURNEYDLC000000", 0x21, false, [{ id: 0x1000, data: journeyDlc }]));
  // A PS4 update is a game package (type 0x1A) whose param.sfo CATEGORY is gp.
  file("mnt/usb0/Journey Update.pkg", fpkg("UP9000-CUSA00694_00-JOURNEYPATCH0000", 0x1a, false, [{ id: 0x1000, data: journeyUpdate }]));
  file("mnt/usb0/PPSA02222 cut short.pkg", fpkg("EP9000-PPSA03333_00-NEVERREAD0000000", 0x1a, true).subarray(0, 0x1040));
  file("outside/sce_sys/icon0.png", PNG);
  // Installed through the console: store games and FPKGs, with metadata in appmeta or inside app.pkg.
  file("user/app/PPSA24913/app.pkg", Buffer.alloc(40));
  file("user/appmeta/PPSA24913/param.json", '{ "titleId": "PPSA24913", "contentVersion": "01.001.001", "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "ACE COMBAT 8" } } }');
  file("user/appmeta/PPSA24913/icon0.png", PNG);
  file("user/app/CUSA00694/app.pkg", pkg(sfo({ APP_VER: "01.00", TITLE: "Journey", TITLE_ID: "CUSA00694" }), PNG));
  // A mounted game's stub has no app.pkg, so it isn't listed, even when its package is on no scanned drive.
  // Journey's real install (app.pkg) stays listed next to its package.
  file("user/app/PPSA25414/sce_sys/param.json", "{}");
  file("user/appmeta/PPSA25414/param.json", '{ "titleId": "PPSA25414", "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "Nine Sols" } } }');
  file("user/app/HAUL00001/sce_sys/param.json", "{}");
  file("user/appmeta/HAUL00001/param.json", '{ "applicationCategoryType": 65536, "titleId": "HAUL00001", "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "Haul" } } }');
  mkdirSync(join(root, "user/app/CUSA00038"), { recursive: true });
  // A homebrew folder registered with the console: the real folder is listed, not its registration.
  file("user/app/TOOL00001/sce_sys/param.json", "{}");
  file("user/appmeta/TOOL00001/param.json", '{ "titleId": "TOOL00001", "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "Tool" } } }');
  file("user/app/notatitle/readme.txt", "x");
  file("mnt/ext1/user/app/PPSA30000/app.pkg", "");
  // The console left an empty folder on the M.2 for a game installed on internal storage: not listed.
  mkdirSync(join(root, "mnt/ext1/user/app/PPSA24913"), { recursive: true });
  file("mnt/ext1/user/appmeta/PPSA30000/param.json", '{ "titleId": "PPSA30000", "contentVersion": "02.000.000", "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "On The M.2" } } }');
  symlinkSync(join(root, "outside"), join(root, "data/PPSA01234/link"));
  server = await startServer(root);
  loader = createServer((_, res) => {
    loaderCalls++;
    const games = loaderGames.map((g) => ({ ...g, runtime_path: "/mnt/sandbox/x", backport_path: "", installed: true, mounted: false, ...g }));
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ status: 0, count: games.length, games }));
  });
  await new Promise<void>((listening) => loader.listen(0, "127.0.0.1", listening));
  withLoader = await startServer(root, { HAUL_LOADER_PORT: String((loader.address() as AddressInfo).port) });
});

afterAll(async () => {
  await server?.stop();
  await withLoader?.stop();
  loader?.close();
  rmSync(root, { recursive: true, force: true });
});

test("lists games, apps, images, packages and payloads in each drive's root and homebrew folder", async () => {
  const response = await get("/api/games");
  expect(response.status).toBe(200);
  const { games } = await response.json();
  games.sort((a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1));
  expect(games).toEqual([
    { drive: "internal", kind: "folder", name: "Café Racer", titleId: "PPSA01234", path: join(root, "data/PPSA01234"), icon: true, size: null, version: null, packing: "zstd" },
    { drive: "internal", kind: "folder", name: "Bloodborne™", titleId: "CUSA00900", path: join(root, "data/homebrew/CUSA00900"), icon: false, size: null, version: "01.09", packing: "plain" },
    { drive: "internal", kind: "folder", name: "Tool", titleId: "TOOL00001", path: join(root, "data/homebrew/Tool"), icon: false, size: null, version: "01.500.300", packing: "lz4" },
    { drive: "internal", kind: "payload", name: "payload.elf", titleId: null, path: join(root, "data/homebrew/payload.elf"), icon: false, size: 77, version: null },
    { drive: "m2", kind: "image", name: "[Game]-[PPSA05555].exfat", titleId: "PPSA05555", path: join(root, "mnt/ext1/[Game]-[PPSA05555].exfat"), icon: false, size: 2048, version: null },
    { drive: "m2", kind: "installed", name: "On The M.2", titleId: "PPSA30000", path: join(root, "mnt/ext1/user/app/PPSA30000"), icon: false, size: null, version: "02.000.000" },
    { drive: "usb0", kind: "package", name: "ASTRO BOT", titleId: "PPSA01111", path: join(root, "mnt/usb0/Astro.pkg"), icon: true, size: 0x1100 + 3 * 32 + 16 + 135 + PNG.length, version: "01.600.000" },
    { drive: "usb0", kind: "package", name: "Journey Soundtrack", titleId: "CUSA00694", path: join(root, "mnt/usb0/Journey DLC.pkg"), icon: false, size: 0x100 + 32 + 132, version: "01.02", dlc: true },
    { drive: "usb0", kind: "package", name: "Journey", titleId: "CUSA00694", path: join(root, "mnt/usb0/Journey Update.pkg"), icon: false, size: 0x100 + 32 + journeyUpdate.length, version: "01.01", update: true },
    { drive: "usb0", kind: "package", name: "PPSA02222 cut short.pkg", titleId: "PPSA02222", path: join(root, "mnt/usb0/PPSA02222 cut short.pkg"), icon: false, size: 0x1040, version: null },
    { drive: "usb0", kind: "image", name: "PPSA06666.ffpfs", titleId: "PPSA06666", path: join(root, "mnt/usb0/homebrew/PPSA06666.ffpfs"), icon: false, size: 20, version: null },
    { drive: "usb0", kind: "image", name: "PPSA07777.FFPKG", titleId: "PPSA07777", path: join(root, "mnt/usb0/homebrew/PPSA07777.FFPKG"), icon: false, size: 10, version: null },
    { drive: "internal", kind: "installed", name: "Journey", titleId: "CUSA00694", path: join(root, "user/app/CUSA00694"), icon: true, size: null, version: "01.00" },
    { drive: "internal", kind: "installed", name: "ACE COMBAT 8", titleId: "PPSA24913", path: join(root, "user/app/PPSA24913"), icon: true, size: null, version: "01.001.001" },
  ]);
});

test("falls back to the first titleName when the default language has none", async () => {
  file("data/PPSA02222/sce_sys/param.json", param("PPSA02222", { "fr-FR": "Jeu" }, "en-US"));
  const { games } = await (await get("/api/games")).json();
  expect(games.find((g: { titleId: string }) => g.titleId === "PPSA02222").name).toBe("Jeu");
});

test("installed games give their icon from appmeta and their size, but can't be hauled", async () => {
  const game = join(root, "user/app/PPSA24913");
  expect(Buffer.from(await (await query("/api/icon", game)).arrayBuffer())).toEqual(PNG);
  expect(await (await query("/api/size", game)).json()).toEqual({ size: 40 });
  const move = await fetch(server.base + `/api/move?path=${encodeURIComponent(game)}&dest=${encodeURIComponent(join(root, "data"))}`, { method: "POST", headers: { "X-Haul": "1" } });
  expect(move.status).toBe(404);
});

test("a broken param.sfo is read safely and the folder name is used", async () => {
  const bad = sfo({ TITLE: "Never shown", TITLE_ID: "CUSA00001" });
  bad.writeUInt32LE(0xffffff00, 12); // data table far past the end of the file
  file("data/homebrew/Broken/sce_sys/param.sfo", bad);
  const { games } = await (await get("/api/games")).json();
  expect(games.find((g: { path: string }) => g.path.endsWith("/Broken"))).toMatchObject({ name: "Broken", titleId: null });
});

test("size adds up the regular files in a folder tree, links not followed", async () => {
  const response = await query("/api/size", join(root, "data/PPSA01234"));
  expect(response.status).toBe(200);
  const files = ["sce_sys/param.json", "sce_sys/icon0.png", "eboot.bin", "data/pak.bin"];
  const expected = files.reduce((sum, f) => sum + statSync(join(root, "data/PPSA01234", f)).size, 0);
  expect(await response.json()).toEqual({ size: expected });
});

test("a size that can't be worked out is null, not what could be counted", async () => {
  // A tree deeper than PATH_MAX, built by renames so no single call needs the long path.
  const name = "d".repeat(250);
  mkdirSync(join(root, "deep0", name), { recursive: true });
  for (let i = 1; i < 18; i++) {
    mkdirSync(join(root, `deep${i}`));
    renameSync(join(root, `deep${i - 1}`), join(root, `deep${i}`, name));
  }
  renameSync(join(root, "deep17"), join(root, "data/Deep"));
  file("data/Deep/readable.bin", Buffer.alloc(100));
  const deep = join(root, "data/Deep");
  expect(await (await query("/api/size", deep)).json()).toEqual({ size: null });
  expect(await (await query("/api/files/info", deep)).json()).toEqual({ size: null, files: null, game: null });
  // Taken apart by renames too, since removing a path that long fails.
  let top = deep;
  for (let i = 0; i < 18; i++) {
    renameSync(join(top, name), join(root, `up${i}`));
    rmSync(top, { recursive: true });
    top = join(root, `up${i}`);
  }
  rmSync(top, { recursive: true });
});

test("size of an image file is its file size", async () => {
  expect(await (await query("/api/size", join(root, "mnt/ext1/[Game]-[PPSA05555].exfat"))).json()).toEqual({ size: 2048 });
});

test("icon serves the game's icon0.png", async () => {
  const response = await query("/api/icon", join(root, "data/PPSA01234"));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG);
});

test.each(["mnt/usb0/Astro.pkg", "user/app/CUSA00694"])("icon serves the icon0.png entry of %s's package", async (path) => {
  const response = await query("/api/icon", join(root, path));
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG);
});

test("icon is 404 when the game has none", async () => {
  expect((await query("/api/icon", join(root, "data/homebrew/Tool"))).status).toBe(404);
  expect((await query("/api/icon", join(root, "mnt/usb0/Journey DLC.pkg"))).status).toBe(404);
});

test.each([
  ["a path outside the scan roots", "outside"],
  ["a scan root itself", "data"],
  ["a path deeper than a root's children", "data/PPSA01234/data"],
  ["a path that climbs out with ..", "data/../outside"],
  ["a missing item", "data/PPSA09999"],
])("size and icon refuse %s", async (_, path) => {
  expect((await query("/api/size", `${root}/${path}`)).status).toBe(404);
  expect((await query("/api/icon", `${root}/${path}`)).status).toBe(404);
});

test("size and icon need a path", async () => {
  expect((await get("/api/size")).status).toBe(400);
  expect((await get("/api/icon")).status).toBe(400);
});

const listed = async (path: string) =>
  (await (await fetch(`${withLoader.base}/api/games`)).json()).games.find((g: { path: string }) => g.path === path);

test("an image a loader registered takes its title ID from the loader, and its name, version and icon from appmeta", async () => {
  const path = join(root, "mnt/usb0/homebrew/Saros.exfat");
  file("mnt/usb0/homebrew/Saros.exfat", "x");
  file("user/appmeta/PPSA11111/param.json", '{ "titleId": "PPSA11111", "contentVersion": "01.002.000", "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "Saros" } } }');
  file("user/appmeta/PPSA11111/icon0.png", PNG);
  loaderGames = [{ path: join(root, "mnt/usb0/homebrew/Other.exfat"), title_id: "PPSA22222" }, { path, title_id: "PPSA11111" }];
  const calls = loaderCalls;
  expect(await listed(path)).toEqual({ drive: "usb0", kind: "image", name: "Saros", titleId: "PPSA11111", path, icon: true, size: 1, version: "01.002.000" });
  // One call for the whole list, though it has several images.
  expect(loaderCalls - calls).toBe(1);
});

test.each([
  ["a PS4 title, with an icon but no param.sfo in appmeta", "CUSA03173", "CUSA03173", true],
  ["a media app", "HAUL00001", "HAUL00001", false],
  ["something that isn't a title ID", "../CUSA03173", null, false],
])("an image registered as %s keeps its file name", async (_, titleIdFromLoader, titleId, icon) => {
  const path = join(root, "mnt/usb0/homebrew/Keep.exfat");
  file("mnt/usb0/homebrew/Keep.exfat", "x");
  file("user/appmeta/CUSA03173/icon0.png", PNG);
  loaderGames = [{ path, title_id: titleIdFromLoader }];
  expect(await listed(path)).toMatchObject({ name: "Keep.exfat", titleId, icon, version: null });
});

test("only the copy the loader mounted is marked mounted, not the next one it lists", async () => {
  const [listedOnly, used] = ["Listed.exfat", "Used.exfat"].map((name) => join(root, "mnt/usb0/homebrew", name));
  file("mnt/usb0/homebrew/Listed.exfat", "x");
  file("mnt/usb0/homebrew/Used.exfat", "x");
  loaderGames = [{ path: listedOnly, title_id: "PPSA44444" }, { path: used, title_id: "PPSA44444", mounted: true }];
  expect(await listed(used)).toMatchObject({ mounted: true });
  expect(await listed(listedOnly)).not.toHaveProperty("mounted");
});

test("an image the loader lists without a title ID doesn't take the next game's", async () => {
  const path = join(root, "mnt/usb0/homebrew/Keep.exfat");
  file("mnt/usb0/homebrew/Keep.exfat", "x");
  loaderGames = [{ path }, { path: join(root, "mnt/usb0/homebrew/Other.exfat"), title_id: "PPSA11111" }];
  expect(await listed(path)).toMatchObject({ name: "Keep.exfat", titleId: null });
});

test("a real install is listed next to a folder or an image of the same game", async () => {
  for (const id of ["PPSA01234", "PPSA05555"]) {
    file(`user/app/${id}/app.pkg`, "");
    file(`user/appmeta/${id}/param.json`, param(id, { "en-US": "Installed" }));
  }
  const { games } = await (await get("/api/games")).json();
  const kinds = (id: string) => games.filter((g: { titleId: string }) => g.titleId === id).map((g: { kind: string }) => g.kind).sort();
  expect(kinds("PPSA01234")).toEqual(["folder", "installed"]);
  expect(kinds("PPSA05555")).toEqual(["image", "installed"]);
});

test("an image's icon comes from appmeta by the title ID its listing gave, and only by a title ID", async () => {
  const icon = (id: string) => get(`/api/icon?path=${encodeURIComponent(join(root, "mnt/usb0/homebrew/PPSA06666.ffpfs"))}${id}`);
  expect(Buffer.from(await (await icon("&id=PPSA24913")).arrayBuffer())).toEqual(PNG);
  expect((await icon("")).status).toBe(404);
  expect((await icon("&id=..%2Fappmeta%2FPPSA24913")).status).toBe(404);
});
