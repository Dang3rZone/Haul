import { lstatSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";
import { sfo } from "./sfo";

// Real icons are a few hundred KB; a big one makes sure the whole file is sent.
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(600 * 1024, 7)]);

let server: Server;
let root: string;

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
  file("data/notagame/readme.txt", "hi");
  file("data/homebrew/Tool/sce_sys/param.json", '{ "titleId": "TOOL00001" }');
  file("data/homebrew/payload.elf", Buffer.alloc(77));
  file("data/homebrew/CUSA00900/sce_sys/param.sfo", sfo({ TITLE: "Bloodborne™", TITLE_00: "ブラッドボーン", TITLE_ID: "CUSA00900" }));
  file("mnt/ext1/[Game]-[PPSA05555].exfat", Buffer.alloc(2048));
  file("mnt/ext1/.hidden.exfat", "x");
  file("mnt/ext1/notes.txt", "x");
  file("mnt/usb0/homebrew/PPSA07777.FFPKG", Buffer.alloc(10));
  file("outside/sce_sys/icon0.png", PNG);
  symlinkSync(join(root, "outside"), join(root, "data/PPSA01234/link"));
  server = await startServer(root);
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("lists games, apps, images and payloads in each drive's root and homebrew folder", async () => {
  const response = await get("/api/games");
  expect(response.status).toBe(200);
  const { games } = await response.json();
  games.sort((a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1));
  expect(games).toEqual([
    { drive: "internal", kind: "folder", name: "Café Racer", titleId: "PPSA01234", path: join(root, "data/PPSA01234"), icon: true, size: null },
    { drive: "internal", kind: "folder", name: "Bloodborne™", titleId: "CUSA00900", path: join(root, "data/homebrew/CUSA00900"), icon: false, size: null },
    { drive: "internal", kind: "folder", name: "Tool", titleId: "TOOL00001", path: join(root, "data/homebrew/Tool"), icon: false, size: null },
    { drive: "internal", kind: "payload", name: "payload.elf", titleId: null, path: join(root, "data/homebrew/payload.elf"), icon: false, size: 77 },
    { drive: "m2", kind: "image", name: "[Game]-[PPSA05555].exfat", titleId: "PPSA05555", path: join(root, "mnt/ext1/[Game]-[PPSA05555].exfat"), icon: false, size: 2048 },
    { drive: "usb0", kind: "image", name: "PPSA07777.FFPKG", titleId: "PPSA07777", path: join(root, "mnt/usb0/homebrew/PPSA07777.FFPKG"), icon: false, size: 10 },
  ]);
});

test("falls back to the first titleName when the default language has none", async () => {
  file("data/PPSA02222/sce_sys/param.json", param("PPSA02222", { "fr-FR": "Jeu" }, "en-US"));
  const { games } = await (await get("/api/games")).json();
  expect(games.find((g: { titleId: string }) => g.titleId === "PPSA02222").name).toBe("Jeu");
});

test("a broken param.sfo is read safely and the folder name is used", async () => {
  const bad = sfo({ TITLE: "Never shown", TITLE_ID: "CUSA00001" });
  bad.writeUInt32LE(0xffffff00, 12); // data table far past the end of the file
  file("data/homebrew/Broken/sce_sys/param.sfo", bad);
  const { games } = await (await get("/api/games")).json();
  expect(games.find((g: { path: string }) => g.path.endsWith("/Broken"))).toMatchObject({ name: "Broken", titleId: null });
});

test("size adds up a folder tree without following links", async () => {
  const response = await query("/api/size", join(root, "data/PPSA01234"));
  expect(response.status).toBe(200);
  const files = ["sce_sys/param.json", "sce_sys/icon0.png", "eboot.bin", "data/pak.bin"];
  const expected = files.reduce((sum, f) => sum + statSync(join(root, "data/PPSA01234", f)).size, 0) +
    lstatSync(join(root, "data/PPSA01234/link")).size;
  expect(await response.json()).toEqual({ size: expected });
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

test("icon is 404 when the game has none", async () => {
  expect((await query("/api/icon", join(root, "data/homebrew/Tool"))).status).toBe(404);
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
