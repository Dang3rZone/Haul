import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";
import { fpkg, sfo } from "./sfo";

// A real Samba server on its own port and folders. It must start as root (sudo -n in CI) to log users in.
const PORT = 20000 + Math.floor(Math.random() * 20000);
const HOST = `127.0.0.1:${PORT}`;
const PASSWORD = "s3cret-pass";
// Not real PNGs: Haul sends the bytes as they are.
const PACKAGE_ICON = Buffer.from("\x89PNG package icon");
const FOLDER_ICON = Buffer.from("\x89PNG folder icon, a little longer");
const me = userInfo().username;
const asRoot = (args: string[]) => (process.getuid?.() === 0 ? args : ["sudo", "-n", ...args]);

let server: Server;
let smbd: ChildProcess;
let root: string;
let shares: string;
const at = (path: string) => join(root, path);
const share = (path: string) => join(shares, path);

const call = async (method: "GET" | "POST", route: string, query: Record<string, string> = {}, pass?: string) => {
  const headers: Record<string, string> = method === "POST" ? { "X-Haul": "1" } : {};
  if (pass !== undefined) headers["X-Library-Pass"] = pass;
  const res = await fetch(`${server.base}/api/library${route}?${new URLSearchParams(query)}`, { method, headers });
  return { status: res.status, text: await res.text() };
};
const json = (r: { text: string }) => JSON.parse(r.text);
const settings = (s: string, user = me) => ({ host: HOST, share: s, user });

const listening = () =>
  new Promise<boolean>((done) => {
    const socket = connect(PORT, "127.0.0.1", () => {
      socket.end();
      done(true);
    }).on("error", () => done(false));
  });

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-library-"));
  shares = mkdtempSync(join(tmpdir(), "haul-shares-"));
  for (const folder of ["user", "data/homebrew"]) mkdirSync(at(folder), { recursive: true });
  // The games share: a folder game, a folder that isn't one, an image, a package, a payload and a dot folder.
  mkdirSync(share("games/Game A/sce_sys"), { recursive: true });
  mkdirSync(share("games/Game A/data/deep"), { recursive: true });
  writeFileSync(share("games/Game A/eboot.bin"), Buffer.alloc(1000));
  writeFileSync(share("games/Game A/data/deep/pack.bin"), Buffer.alloc(5000));
  const param = { titleId: "PPSA01234", contentVersion: "01.002.000", defaultLanguage: "en-US", localizedParameters: { "en-US": { titleName: "Game A Title" } } };
  writeFileSync(share("games/Game A/sce_sys/param.json"), JSON.stringify(param));
  writeFileSync(share("games/Game A/sce_sys/icon0.png"), FOLDER_ICON);
  mkdirSync(share("games/Not a game"));
  writeFileSync(share("games/Big PPSA05555.exfat"), Buffer.alloc(3000));
  writeFileSync(share("games/thing.pkg"), Buffer.alloc(2000));
  // Packages named by their header, not their file name.
  const horizon = { titleId: "PPSA01521", contentVersion: "01.040.000", defaultLanguage: "en-US", localizedParameters: { "en-US": { titleName: "Horizon Forbidden West" } } };
  writeFileSync(share("games/PPSA01521.pkg"), fpkg("UP9000-PPSA01521_00-HORIZONFW0000000", 0x1a, true, [{ id: 0x2000, data: JSON.stringify(horizon) }, { id: 0x1200, data: PACKAGE_ICON }]));
  writeFileSync(share("games/extra.pkg"), fpkg("UP9000-CUSA00694_00-JOURNEYDLC000000", 0x21, false, [{ id: 0x1000, data: sfo({ TITLE: "Journey Soundtrack", TITLE_ID: "CUSA00694" }) }]));
  writeFileSync(share("games/payload.elf"), "x");
  mkdirSync(share("games/.hidden"));
  mkdirSync(share("guest"));
  writeFileSync(share("guest/Other CUSA00001.ffpkg"), "x");
  mkdirSync(share("locked"));
  chmodSync(share("locked"), 0o700);
  chmodSync(shares, 0o755);
  for (const s of ["games", "guest"]) spawnSync("chmod", ["-R", "a+rX", share(s)]);

  const state = join(shares, "state");
  for (const d of ["lock", "state", "cache", "private", "pid", "ncalrpc"]) mkdirSync(join(state, d), { recursive: true });
  const conf = join(shares, "smb.conf");
  writeFileSync(
    conf,
    [
      "[global]",
      `smb ports = ${PORT}`,
      "interfaces = 127.0.0.1",
      "bind interfaces only = yes",
      `lock directory = ${state}/lock`,
      `state directory = ${state}/state`,
      `cache directory = ${state}/cache`,
      `private dir = ${state}/private`,
      `pid directory = ${state}/pid`,
      `ncalrpc dir = ${state}/ncalrpc`,
      `log file = ${state}/log`,
      "map to guest = Bad User",
      "disable spoolss = yes",
      "load printers = no",
      "[games]",
      `path = ${share("games")}`,
      `valid users = ${me}`,
      "[guest]",
      `path = ${share("guest")}`,
      "guest ok = yes",
      "guest only = yes",
      // The user gets in, but the folder itself refuses the account the share runs as.
      "[locked]",
      `path = ${share("locked")}`,
      `valid users = ${me}`,
      "force user = nobody",
      "",
    ].join("\n"),
  );
  const [cmd, ...args] = asRoot(["smbpasswd", "-c", conf, "-a", "-s", me]);
  expect(spawnSync(cmd, args, { input: `${PASSWORD}\n${PASSWORD}\n` }).status).toBe(0);
  const [daemon, ...daemonArgs] = asRoot(["smbd", "-F", "--no-process-group", "-s", conf]);
  // smbd signals its whole process group when it stops, so it gets a group of its own.
  smbd = spawn(daemon, daemonArgs, { stdio: "ignore", detached: true });
  for (let i = 0; i < 100 && !(await listening()); i++) await new Promise((r) => setTimeout(r, 100));
  server = await startServer(root);
}, 30000);

afterAll(async () => {
  await server?.stop();
  smbd?.kill();
  const [rm, ...rmArgs] = asRoot(["rm", "-rf", shares]);
  spawnSync(rm, rmArgs);
  rmSync(root, { recursive: true, force: true });
});

test("with no library saved there's nothing to list", async () => {
  expect(json(await call("GET", ""))).toEqual({ library: null });
  expect((await call("GET", "/games")).status).toBe(404);
  expect((await call("POST", "/remove")).status).toBe(404);
});

test("Test names what went wrong", async () => {
  const failed = async (query: Record<string, string>, pass?: string) => {
    const r = await call("POST", "/test", query, pass);
    return [r.status, json(r).error];
  };
  expect(await failed(settings("games"), "wrong")).toEqual([502, "login"]);
  expect(await failed(settings("nowhere"), PASSWORD)).toEqual([502, "share"]);
  expect(await failed(settings("locked"), PASSWORD)).toEqual([502, "access"]);
  expect(await failed({ ...settings("games"), host: "127.0.0.1:1" }, PASSWORD)).toEqual([502, "unreachable"]);
  expect(await failed({ ...settings("games"), host: "" }, PASSWORD)).toEqual([400, "bad settings"]);
  expect(await failed({ ...settings("games"), share: "a/b" }, PASSWORD)).toEqual([400, "bad settings"]);
  expect(await failed({ ...settings("games"), user: "line\nbreak" }, PASSWORD)).toEqual([400, "bad settings"]);
  expect(json(await call("GET", ""))).toEqual({ library: null });
});

test("a saved share keeps its password on the console and never sends it back", async () => {
  const saved = await call("POST", "/save", settings("games"), PASSWORD);
  expect(saved.status).toBe(200);
  expect(json(saved).library).toMatchObject({ host: HOST, share: "games", user: me, password: true, error: null });
  expect(json(saved).library.total).toBeGreaterThan(0);
  expect(statSync(at("data/haul/library")).mode & 0o777).toBe(0o600);
  expect(readFileSync(at("data/haul/library"), "utf8")).toContain(`pass=${PASSWORD}\n`);

  const got = await call("GET", "");
  expect(json(got).library).toMatchObject({ share: "games", password: true, error: null });
  for (const r of [saved, got]) expect(r.text).not.toContain(PASSWORD);
  expect(readFileSync(at("data/haul/log"), "utf8")).not.toContain(PASSWORD);
});

test("without a new password the saved one is used, only for the same address, share and user", async () => {
  expect((await call("POST", "/test", settings("games"))).status).toBe(200);
  // Another address with the same share and user gets no password, so the share turns it away.
  expect((await call("POST", "/test", { ...settings("games"), host: `localhost:${PORT}` })).status).toBe(502);
});

test("Files never lists, reads, finds or downloads the settings file", async () => {
  const listing = await (await fetch(`${server.base}/api/files?path=${encodeURIComponent(at("data/haul"))}`)).json();
  expect(listing.entries.map((e: { name: string }) => e.name)).not.toContain("library");
  for (const route of ["read", "download", "info"]) {
    expect((await fetch(`${server.base}/api/files/${route}?path=${encodeURIComponent(at("data/haul/library"))}`)).status).toBe(400);
  }
  const folder = await fetch(`${server.base}/api/files/download?path=${encodeURIComponent(at("data/haul"))}`);
  expect(folder.status).toBe(200);
  expect(await folder.text()).not.toContain(PASSWORD);
  const found = await (await fetch(`${server.base}/api/files/search?q=library`)).json();
  expect(found.results).toEqual([]);
});

test("the share's top folder lists its games: folders by param.json, packages by their header, images by file name", async () => {
  const r = await call("GET", "/games");
  expect(r.status).toBe(200);
  const games = json(r).games.sort((a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path));
  const base = `smb://${HOST}/games/`;
  expect(games).toEqual([
    { drive: "library", kind: "image", name: "Big PPSA05555.exfat", titleId: "PPSA05555", path: base + "Big PPSA05555.exfat", icon: false, size: 3000 },
    { drive: "library", kind: "package", name: "Journey Soundtrack", titleId: "CUSA00694", path: base + "extra.pkg", icon: false, dlc: true, size: statSync(share("games/extra.pkg")).size },
    { drive: "library", kind: "folder", name: "Game A Title", titleId: "PPSA01234", path: base + "Game A", icon: true, version: "01.002.000", size: null },
    { drive: "library", kind: "package", name: "Horizon Forbidden West", titleId: "PPSA01521", path: base + "PPSA01521.pkg", icon: true, version: "01.040.000", size: statSync(share("games/PPSA01521.pkg")).size },
    // A header that can't be read leaves the file name.
    { drive: "library", kind: "package", name: "thing.pkg", titleId: null, path: base + "thing.pkg", icon: false, size: 2000 },
  ]);
});

test("a package's or folder's icon is read over the share, and anything else has none", async () => {
  const base = `smb://${HOST}/games/`;
  const icon = (name: string) => fetch(`${server.base}/api/library/icon?path=${encodeURIComponent(base + name)}`);
  for (const [name, png] of [["PPSA01521.pkg", PACKAGE_ICON], ["Game A", FOLDER_ICON]] as const) {
    const r = await icon(name);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await r.arrayBuffer()).equals(png)).toBe(true);
  }
  for (const name of ["extra.pkg", "thing.pkg", "Big PPSA05555.exfat", "Not a game"]) expect((await icon(name)).status).toBe(404);
  expect((await fetch(`${server.base}/api/library/icon?path=${encodeURIComponent(`smb://${HOST}/guest/x.pkg`)}`)).status).toBe(400);
});

test("a game's size is measured over the share and kept until its folder changes", async () => {
  const size = async (path: string) => {
    const r = await call("GET", "/size", { path });
    return r.status === 200 ? json(r).size : r.status;
  };
  const base = `smb://${HOST}/games/`;
  const first = 1000 + 5000 + statSync(share("games/Game A/sce_sys/param.json")).size + FOLDER_ICON.length;
  expect(await size(base + "Game A")).toBe(first);
  expect(await size(base + "thing.pkg")).toBe(2000);
  // A change deep inside keeps the remembered size, a change in the game's own folder measures it again.
  writeFileSync(share("games/Game A/data/deep/more.bin"), Buffer.alloc(700));
  expect(await size(base + "Game A")).toBe(first);
  writeFileSync(share("games/Game A/top.bin"), Buffer.alloc(300));
  expect(await size(base + "Game A")).toBe(first + 700 + 300);
  for (const bad of [`smb://other/games/Game A`, base + "..", base + "Game A/data", base]) expect(await size(bad)).toBe(400);
  expect(await size(base + "gone")).toBe(502);
});

test("a guest share needs no user or password, and Remove forgets the library", async () => {
  const saved = await call("POST", "/save", settings("guest", ""), "");
  expect(json(saved).library).toMatchObject({ share: "guest", user: "", password: false, error: null });
  expect(json(await call("GET", "/games")).games.map((g: { name: string }) => g.name)).toEqual(["Other CUSA00001.ffpkg"]);
  expect(json(await call("POST", "/remove"))).toEqual({ library: null });
  expect(() => statSync(at("data/haul/library"))).toThrow();
  expect(json(await call("GET", ""))).toEqual({ library: null });
});
