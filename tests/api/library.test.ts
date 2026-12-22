import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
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
  // A share whose PC says it has 10 KB free, for the space check on moves.
  mkdirSync(share("tiny"));
  writeFileSync(join(shares, "dfree"), "#!/bin/sh\necho 100 10\n", { mode: 0o755 });
  chmodSync(share("locked"), 0o700);
  chmodSync(shares, 0o755);
  for (const s of ["games", "guest", "tiny"]) spawnSync("chmod", ["-R", "a+rX", share(s)]);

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
      "read only = no",
      "[tiny]",
      `path = ${share("tiny")}`,
      `valid users = ${me}`,
      "read only = no",
      `dfree command = ${join(shares, "dfree")}`,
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
  // Copies wait 100 ms a request, so a test can cancel one. /data counts as FAT32, for the 4 GB check.
  server = await startServer(root, { HAUL_SLOW_COPY: "100", HAUL_FAT32: at("data") });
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

test("a NAS waking up gets 30 seconds to answer", async () => {
  // Stands in for a sleeping NAS: the share's first answer is held 12 s, past the 10 s Haul used to wait.
  const proxy = createServer((client) => {
    const share = connect(PORT, "127.0.0.1");
    let held = true;
    share.on("data", (data) => {
      if (!held) return client.write(data);
      share.pause();
      setTimeout(() => {
        held = false;
        client.write(data);
        share.resume();
      }, 12000);
    });
    client.pipe(share);
    for (const end of [client, share]) end.on("error", () => (client.destroy(), share.destroy()));
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  const { port } = proxy.address() as { port: number };
  try {
    expect((await call("POST", "/test", { ...settings("games"), host: `127.0.0.1:${port}` }, PASSWORD)).status).toBe(200);
  } finally {
    proxy.close();
  }
}, 40000);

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

const MB = 1024 * 1024;
const library = (name = "") => `smb://${HOST}/games${name ? "/" + name : ""}`;
const post = (route: string) => fetch(`${server.base}${route}`, { method: "POST", headers: { "X-Haul": "1" } });
const move = (path: string, dest: string) => post(`/api/move?${new URLSearchParams({ path, dest })}`);
type Task = { id: number; state: string; done: number; error: string | null };
const task = async (id: number): Promise<Task> => (await (await fetch(`${server.base}/api/tasks`)).json()).tasks.find((t: Task) => t.id === id);
async function finished(id: number) {
  for (let i = 0; i < 300; i++) {
    const t = await task(id);
    if (!["queued", "running"].includes(t.state)) return t;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`task ${id} never ended`);
}
const moved = async (path: string, dest: string) => {
  const r = await move(path, dest);
  expect(r.status).toBe(202);
  return finished((await r.json()).id);
};
/** Every file below a folder with its bytes, by its path inside it. */
const files = (dir: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const path = join(e.parentPath, e.name);
        return [path.slice(dir.length + 1), readFileSync(path).toString("base64")];
      }),
  );
const temps = () => readdirSync(share("games")).filter((n) => n.startsWith(".haul-"));

test("a folder game and a package move to the library and back, through a temp, every byte intact", async () => {
  expect((await call("POST", "/save", settings("games"), PASSWORD)).status).toBe(200);
  const folder = at("data/homebrew/Parked");
  mkdirSync(join(folder, "sce_sys"), { recursive: true });
  mkdirSync(join(folder, "data/empty"), { recursive: true });
  writeFileSync(join(folder, "eboot.bin"), Buffer.alloc(3000, 1));
  writeFileSync(join(folder, "sce_sys/param.json"), JSON.stringify({ titleId: "PPSA07777", localizedParameters: { defaultLanguage: "en-US", "en-US": { titleName: "Parked" } } }));
  // Over two requests' worth, with a different byte in each part.
  writeFileSync(join(folder, "data/pack.bin"), Buffer.concat([Buffer.alloc(5 * MB, 2), Buffer.alloc(3 * MB + 17, 3)]));
  const before = files(folder);
  writeFileSync(at("data/homebrew/Parked.pkg"), Buffer.alloc(6000, 4));

  const bytes = 3000 + 8 * MB + 17 + statSync(join(folder, "sce_sys/param.json")).size;
  // Progress counts every byte once.
  expect(await moved(folder, library())).toMatchObject({ state: "done", error: null, done: bytes });
  expect(existsSync(folder)).toBe(false);
  expect(files(share("games/Parked"))).toEqual(before);
  expect(existsSync(share("games/Parked/data/empty"))).toBe(true);
  expect(await moved(at("data/homebrew/Parked.pkg"), library())).toMatchObject({ state: "done" });
  expect(readFileSync(share("games/Parked.pkg")).equals(Buffer.alloc(6000, 4))).toBe(true);
  expect(temps()).toEqual([]);
  const listed = json(await call("GET", "/games")).games.map((g: { path: string }) => g.path);
  expect(listed).toEqual(expect.arrayContaining([library("Parked"), library("Parked.pkg")]));

  expect(await moved(library("Parked"), at("data/homebrew"))).toMatchObject({ state: "done", error: null });
  expect(files(folder)).toEqual(before);
  // The console refuses to run a file nobody may execute (#267).
  expect(statSync(join(folder, "eboot.bin")).mode & 0o100).toBe(0o100);
  expect(existsSync(share("games/Parked"))).toBe(false);
  expect(await moved(library("Parked.pkg"), at("data/homebrew"))).toMatchObject({ state: "done" });
  expect(readFileSync(at("data/homebrew/Parked.pkg")).equals(Buffer.alloc(6000, 4))).toBe(true);
  expect(existsSync(share("games/Parked.pkg"))).toBe(false);
  expect(readdirSync(at("data/homebrew")).filter((n) => n.startsWith(".haul-"))).toEqual([]);
  rmSync(folder, { recursive: true });
  rmSync(at("data/homebrew/Parked.pkg"));
});

test("moves check the library's names and space first, and a file over 4 GB never goes to FAT32", async () => {
  mkdirSync(at("data/homebrew/Game A/sce_sys"), { recursive: true });
  writeFileSync(at("data/homebrew/Game A/sce_sys/param.json"), "{}");
  const clash = await move(at("data/homebrew/Game A"), library());
  expect(clash.status).toBe(409);
  expect(await clash.json()).toEqual({ error: "exists", suggestion: "Game A (2)" });
  // Only the share's top folder is a destination, and a library game only goes to the console.
  expect((await move(at("data/homebrew/Game A"), library("Game A Title"))).status).toBe(404);
  expect((await move(library("Big PPSA05555.exfat"), library())).status).toBe(404);
  expect((await move(`smb://other/games/Big PPSA05555.exfat`, at("data/homebrew"))).status).toBe(404);

  writeFileSync(share("games/Huge.exfat"), "");
  truncateSync(share("games/Huge.exfat"), 5 * 1024 * MB);
  const huge = await move(library("Huge.exfat"), at("data/homebrew"));
  expect(huge.status).toBe(400);
  expect((await huge.json()).error).toBe("a file is over 4 GB, which a FAT32 drive can't hold");
  rmSync(share("games/Huge.exfat"));

  expect((await call("POST", "/save", { host: HOST, share: "tiny", user: me }, PASSWORD)).status).toBe(200);
  writeFileSync(at("data/homebrew/Game A/eboot.bin"), Buffer.alloc(20000));
  const full = await move(at("data/homebrew/Game A"), `smb://${HOST}/tiny`);
  expect(full.status).toBe(507);
  expect(await full.json()).toMatchObject({ error: "not enough space", free: 10 * 1024 });
  expect(readdirSync(share("tiny"))).toEqual([]);
  expect((await call("POST", "/save", settings("games"), PASSWORD)).status).toBe(200);
  rmSync(at("data/homebrew/Game A"), { recursive: true });
});

test("a cancelled move to the library leaves the game where it was and no temp on the share", async () => {
  const folder = at("data/homebrew/Slow");
  mkdirSync(join(folder, "sce_sys"), { recursive: true });
  writeFileSync(join(folder, "sce_sys/param.json"), "{}");
  writeFileSync(join(folder, "pack.bin"), Buffer.alloc(40 * MB, 5));
  const r = await move(folder, library());
  const { id } = await r.json();
  for (let i = 0; i < 100 && !((await task(id)).done > 0); i++) await new Promise((res) => setTimeout(res, 20));
  expect((await post(`/api/tasks/cancel?id=${id}`)).status).toBe(200);
  expect(await finished(id)).toMatchObject({ state: "canceled" });
  expect(statSync(join(folder, "pack.bin")).size).toBe(40 * MB);
  expect(existsSync(share("games/Slow"))).toBe(false);
  expect(temps()).toEqual([]);
  expect(existsSync(at("data/haul/library-temp"))).toBe(false);
  rmSync(folder, { recursive: true });
});

test("a share temp a cut network left behind goes on the next connection to that share", async () => {
  mkdirSync(share("games/.haul-77/deep"), { recursive: true });
  writeFileSync(share("games/.haul-77/deep/part.bin"), "x");
  spawnSync("chmod", ["-R", "a+rwX", share("games/.haul-77")]);
  mkdirSync(at("data/haul"), { recursive: true });
  writeFileSync(at("data/haul/library-temp"), library(".haul-77"));
  expect((await call("GET", "/games")).status).toBe(200);
  expect(temps()).toEqual([]);
  expect(existsSync(at("data/haul/library-temp"))).toBe(false);
});

test("a library package installs through Haul's link, streamed from the share in the ranges the console asks for (#250)", async () => {
  expect((await call("POST", "/save", settings("games"), PASSWORD)).status).toBe(200);
  const param = { titleId: "PPSA25414", contentVersion: "01.000.000", defaultLanguage: "en-US", localizedParameters: { "en-US": { titleName: "Nine Sols" } } };
  // Over one share request's worth (4 MB), with a different byte in each part.
  const whole = Buffer.concat([fpkg("JP4443-PPSA25414_00-NINESOLS00000000", 0x1a, true, [{ id: 0x2000, data: JSON.stringify(param) }]), Buffer.alloc(5 * MB, 5), Buffer.alloc(MB + 3, 6)]);
  writeFileSync(share("games/PPSA25414.pkg"), whole);
  spawnSync("chmod", ["a+r", share("games/PPSA25414.pkg")]);
  const res = await post(`/api/install?${new URLSearchParams({ path: library("PPSA25414.pkg") })}`);
  expect(res.status).toBe(202);
  const { id } = await res.json();
  const read = async (range: string) => Buffer.from(await (await fetch(`${server.base}/api/install/pkg`, { headers: { Range: range } })).arrayBuffer());
  // The link answers once the header was read over the share and the console was called.
  await expect.poll(async () => (await fetch(`${server.base}/api/install/pkg`, { headers: { Range: "bytes=0-0" } })).status).toBe(206);
  // A task reading the library counts as running for Quit and Update.
  expect((await post("/api/quit")).status).toBe(409);
  expect(await read(`bytes=${whole.length - 10}-`)).toEqual(whole.subarray(-10));
  const split = 4 * MB + 100;
  expect(Buffer.concat([await read(`bytes=0-${split - 1}`), await read(`bytes=${split}-${whole.length - 1}`)])).toEqual(whole);
  mkdirSync(at("user/app/PPSA25414"), { recursive: true });
  writeFileSync(at("user/app/PPSA25414/app.pkg"), "installed");
  expect(await finished(id)).toMatchObject({ state: "done", done: whole.length, total: whole.length });
  rmSync(at("user/app/PPSA25414"), { recursive: true });
  rmSync(share("games/PPSA25414.pkg"));
});
