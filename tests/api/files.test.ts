import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";
import { fpkg, pkg, sfo } from "./sfo";

let server: Server;
let root: string;

function file(path: string, content: string | Buffer = "") {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

const title = (id: string, name: string) =>
  `{ "localizedParameters" : { "en-US" : { "titleName" : "${name}" }, "defaultLanguage" : "en-US" }, "titleId" : "${id}" }`;

const list = async (path?: string) => {
  const res = await fetch(server.base + "/api/files" + (path === undefined ? "" : `?path=${encodeURIComponent(path)}`));
  return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-files-"));
  file("user/app/PPSA01111/app.pkg", Buffer.alloc(300));
  file("user/app/CUSA03333/app.pkg", "");
  file("user/app/CUSA00694/app.pkg", pkg(sfo({ TITLE: "Journey", TITLE_ID: "CUSA00694", APP_VER: "01.05" })));
  file("user/app/CUSA00666/app.pkg", Buffer.concat([pkg(sfo({ TITLE: "Never shown" })).subarray(0, 0x20), Buffer.alloc(8, 0xff)]));
  file("user/appmeta/CUSA03333/param.sfo", sfo({ TITLE: "Gran Turismo Sport", TITLE_ID: "CUSA03333" }));
  file("user/app/PPSA02222/sce_sys/param.json", title("PPSA02222", "Own Name"));
  file("user/app/PPSA03333-app0/eboot.bin", "");
  file("user/app/notes.txt", "hello");
  file("user/app/.hidden", "");
  file("user/appmeta/PPSA01111/param.json", title("PPSA01111", "Leftover Game"));
  file("user/appmeta/PPSA02222/param.json", title("PPSA02222", "Appmeta Name"));
  file("user/appmeta/PPSA03333/param.json", title("PPSA03333", "Dump Game"));
  mkdirSync(join(root, "mnt/usb0"), { recursive: true });
  file("mnt/usb0/homebrew/Astro Bot/sce_sys/param.json", '{ "titleId": "PPSA05555", "contentVersion": "01.002.000", "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "Astro Bot" } } }');
  file("mnt/usb0/homebrew/Astro Bot/eboot.bin", Buffer.alloc(40));
  file("mnt/usb0/PPSA01111.txt", "");
  symlinkSync(join(root, "user"), join(root, "data"));
  symlinkSync(join(root, "user/app/notes.txt"), join(root, "user/app/link.txt"));
  server = await startServer(root);
});

afterAll(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

test("lists the console root when no path is given", async () => {
  const { status, body } = await list();
  expect(status).toBe(200);
  expect(body.root).toBe(root);
  expect(body.path).toBe(root);
  expect(body.entries.map((e: { name: string; folder: boolean; link: boolean }) => [e.name, e.folder, e.link])).toEqual([
    ["mnt", true, false],
    ["user", true, false],
    ["data", false, true],
  ]);
});

test("lists folders first, then files, with sizes, dates and game names on title ID folders", async () => {
  const { body } = await list(join(root, "user/app"));
  expect(body.entries).toEqual([
    { name: "CUSA00666", folder: true, link: false, size: null, writable: false, downloadable: true, mtime: expect.any(Number), title: null },
    { name: "CUSA00694", folder: true, link: false, size: null, writable: false, downloadable: true, mtime: expect.any(Number), title: "Journey" },
    { name: "CUSA03333", folder: true, link: false, size: null, writable: false, downloadable: true, mtime: expect.any(Number), title: "Gran Turismo Sport" },
    { name: "PPSA01111", folder: true, link: false, size: null, writable: false, downloadable: true, mtime: expect.any(Number), title: "Leftover Game" },
    { name: "PPSA02222", folder: true, link: false, size: null, writable: false, downloadable: true, mtime: expect.any(Number), title: "Own Name" },
    { name: "PPSA03333-app0", folder: true, link: false, size: null, writable: false, downloadable: true, mtime: expect.any(Number), title: "Dump Game" },
    { name: ".hidden", folder: false, link: false, size: 0, writable: false, downloadable: true, mtime: expect.any(Number), title: null },
    { name: "link.txt", folder: false, link: true, size: null, writable: false, downloadable: false, mtime: expect.any(Number), title: null },
    { name: "notes.txt", folder: false, link: false, size: 5, writable: false, downloadable: true, mtime: Math.floor(statSync(join(root, "user/app/notes.txt")).mtimeMs / 1000), title: null },
  ]);
});

test("packages are named from their own metadata, like in Games; other files and unreadable packages get none", async () => {
  const param = '{ "titleId": "PPSA34056", "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "Rayman Legends Retold" } } }';
  file("data/pkgs/EP0001-PPSA34056_00-GAME000000000000.pkg", fpkg("EP0001-PPSA34056_00-GAME000000000000", 0x20, true, [{ id: 0x2000, data: param }]));
  file("data/pkgs/journey.PKG", fpkg("UP9000-CUSA00694_00-JOURNEY000000000", 0x1a, false, [{ id: 0x1000, data: sfo({ TITLE: "Journey", TITLE_ID: "CUSA00694" }) }]));
  file("data/pkgs/broken.pkg", "not a package");
  file("data/pkgs/PPSA01111.exfat", "x");
  const { body } = await list(join(root, "data/pkgs"));
  expect(body.entries.map((e: { name: string; title: string | null }) => [e.name, e.title])).toEqual([
    ["EP0001-PPSA34056_00-GAME000000000000.pkg", "Rayman Legends Retold"],
    ["PPSA01111.exfat", null],
    ["broken.pkg", null],
    ["journey.PKG", "Journey"],
  ]);
  rmSync(join(root, "data/pkgs"), { recursive: true });
});

test("lists links without following them, and opens a link to a folder when asked", async () => {
  const { status, body } = await list(join(root, "data"));
  expect(status).toBe(200);
  // haul/ is Haul's own folder: its log is written there at start.
  expect(body.entries.map((e: { name: string }) => e.name)).toEqual(["app", "appmeta", "haul"]);
});

test("refuses paths outside the console or with . and .. parts", async () => {
  for (const path of ["/etc", root + "/user/../..", root + "/user/./app", root + "//user", root + "/user/", root + "x"]) {
    expect((await list(path)).status, path).toBe(400);
  }
});

test("answers 404 for a missing folder or a file", async () => {
  expect((await list(join(root, "user/nope"))).status).toBe(404);
  expect((await list(join(root, "user/app/notes.txt"))).status).toBe(404);
});

const size = async (path: string) => {
  const res = await fetch(server.base + `/api/files/info?path=${encodeURIComponent(path)}`);
  return { status: res.status, body: await res.json() };
};

test("Info reads a game file as Games does: a package's header, an image's file name, anywhere, and nothing else", async () => {
  const param = '{ "titleId": "PPSA34056", "contentVersion": "01.000.002", "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "Rayman Legends Retold" } } }';
  file("mnt/usb0/info/rayman.pkg", fpkg("EP0001-PPSA34056_00-GAME000000000000", 0x20, true, [{ id: 0x2000, data: param }]));
  file("mnt/usb0/info/Saros [PPSA07632].exfat", Buffer.alloc(10));
  file("mnt/usb0/info/broken CUSA00694.pkg", "not a package");
  file("mnt/usb0/info/tool.elf", "x");
  file("mnt/loose.ffpkg", Buffer.alloc(4));
  const pkgSize = statSync(join(root, "mnt/usb0/info/rayman.pkg")).size;
  expect((await size(join(root, "mnt/usb0/info/rayman.pkg"))).body).toEqual({ size: pkgSize, files: 1, game: { titleId: "PPSA34056", name: "Rayman Legends Retold", version: "01.000.002" } });
  expect((await size(join(root, "mnt/usb0/info/Saros [PPSA07632].exfat"))).body).toEqual({ size: 10, files: 1, game: { titleId: "PPSA07632", name: "Saros [PPSA07632].exfat", version: null } });
  expect((await size(join(root, "mnt/usb0/info/broken CUSA00694.pkg"))).body).toEqual({ size: 13, files: 1, game: { titleId: "CUSA00694", name: "broken CUSA00694.pkg", version: null } });
  expect((await size(join(root, "mnt/loose.ffpkg"))).body).toEqual({ size: 4, files: 1, game: null });
  for (const path of ["mnt/usb0/info/tool.elf", "user/app/notes.txt", "user/app/link.txt"]) {
    expect(await size(join(root, path)), path).toEqual({ status: 400, body: { error: "Info is for folders and game files" } });
  }
});

test("works out a folder's size and file count on a game drive", async () => {
  expect((await size(join(root, "user/app/PPSA01111"))).body).toMatchObject({ size: 300, files: 1 });
  expect((await size(join(root, "mnt"))).status).toBe(403);
  const param = statSync(join(root, "mnt/usb0/homebrew/Astro Bot/sce_sys/param.json")).size;
  expect((await size(join(root, "mnt/usb0/homebrew"))).body).toEqual({ size: 40 + param, files: 2, game: null });
});

test("names the game in a folder: its own sce_sys whatever the folder's name, else appmeta or app.pkg for a title ID", async () => {
  expect((await size(join(root, "mnt/usb0/homebrew/Astro Bot"))).body.game).toEqual({ titleId: "PPSA05555", name: "Astro Bot", version: "01.002.000" });
  expect((await size(join(root, "user/app/PPSA02222"))).body.game).toEqual({ titleId: "PPSA02222", name: "Own Name", version: null });
  expect((await size(join(root, "user/app/PPSA01111"))).body.game).toEqual({ titleId: "PPSA01111", name: "Leftover Game", version: null });
  expect((await size(join(root, "user/app/CUSA00694"))).body.game).toEqual({ titleId: "CUSA00694", name: "Journey", version: "01.05" });
  // Only folders and game files hold games: a .txt named after a title ID gets no Info.
  expect((await size(join(root, "mnt/usb0/PPSA01111.txt"))).status).toBe(400);
  // Listings only look inside folders named after a title ID, which keeps big folders quick.
  expect((await list(join(root, "mnt/usb0/homebrew"))).body.entries[0]).toMatchObject({ name: "Astro Bot", title: null });
  expect((await size(join(root, "user/app/PPSA03333-app0"))).body.game).toMatchObject({ titleId: "PPSA03333", name: "Dump Game" });
});

test("refuses folder sizes outside game drives, so system folders are never walked", async () => {
  expect((await size(join(root, "mnt"))).status).toBe(403);
  expect((await size(root + "/user/../mnt")).status).toBe(400);
  expect((await size(join(root, "user/nope"))).status).toBe(404);
});

const read = (path: string) => fetch(server.base + `/api/files/read?path=${encodeURIComponent(path)}`);

test("reads a file for the viewer: text as plain text, images with their type", async () => {
  file("user/app/PPSA01111/app.json", '{"numberOfSplitFiles":1}');
  file("user/app/PPSA01111/sce_sys/icon0.png", Buffer.from("89504e470d0a1a0a", "hex"));
  const text = await read(join(root, "user/app/PPSA01111/app.json"));
  expect(text.status).toBe(200);
  expect(text.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(await text.text()).toBe('{"numberOfSplitFiles":1}');
  const image = await read(join(root, "user/app/PPSA01111/sce_sys/icon0.png"));
  expect(image.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await image.arrayBuffer())).toEqual(Buffer.from("89504e470d0a1a0a", "hex"));
});

test("the viewer only reads regular files of up to 8 MB", async () => {
  execFileSync("mkfifo", [join(root, "user/pipe")]);
  file("user/big.bin", Buffer.alloc(8 * 1024 * 1024 + 1));
  expect((await read(join(root, "user/pipe"))).status).toBe(400);
  expect((await read(join(root, "user/app"))).status).toBe(400);
  expect((await read(join(root, "user/app/link.txt"))).status).toBe(400);
  expect((await read(join(root, "user/big.bin"))).status).toBe(413);
  expect((await read(join(root, "user/nope.txt"))).status).toBe(404);
  expect((await read("/etc/passwd")).status).toBe(400);
});
