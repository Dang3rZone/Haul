import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

// Haul's Linux build fakes what the console reports: HAUL_RUNNING is the running title ID, and HAUL_MOUNTS the
// two mounts Haul asks about, as "<on>=<from>" lines.
const APP0 = "/mnt/sandbox/PPSA17599_000/app0";
const SYSTEM_APP = "/system_ex/app/PPSA17599";

let root: string;
let loader: HttpServer;
let loaderPort: number;
let closedPort: number;
let loaderGames: unknown[];
const servers: Server[] = [];
const at = (path: string) => join(root, path);

function file(path: string, content: string | Buffer = "") {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), content);
}

function game(path: string, titleId: string) {
  file(`${path}/sce_sys/param.json`, JSON.stringify({ titleId }));
  file(`${path}/eboot.bin`, Buffer.alloc(100, 7));
}

async function start(env: Record<string, string>) {
  const server = await startServer(root, { HAUL_LOADER_PORT: String(closedPort), ...env });
  servers.push(server);
  return server;
}

const mounts = (source: string) => ({ HAUL_RUNNING: "PPSA17599", HAUL_MOUNTS: `${APP0}=${SYSTEM_APP}\n${SYSTEM_APP}=${source}` });

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-running-"));
  for (const dir of ["user", "data", "mnt/usb0"]) mkdirSync(at(dir), { recursive: true });
  // Two copies of the running game, and another game.
  game("mnt/usb0/homebrew/Clair", "PPSA17599");
  game("data/homebrew/Clair", "PPSA17599");
  game("data/homebrew/Other", "PPSA01234");
  // An installed game.
  file("user/app/PPSA07631/app.pkg", Buffer.alloc(40));
  file("user/appmeta/PPSA07631/param.json", '{ "titleId": "PPSA07631", "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "Installed" } } }');
  // A loader that lists the /data copy as mounted.
  loaderGames = [
    { path: "/elsewhere/Clair", title_id: "PPSA17599", mounted: false },
    { path: at("data/homebrew/Clair"), title_id: "PPSA17599", mounted: true },
  ];
  loader = createServer((_, res) => {
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ status: 0, count: loaderGames.length, games: loaderGames }));
  });
  await new Promise<void>((listening) => loader.listen(0, "127.0.0.1", listening));
  loaderPort = (loader.address() as AddressInfo).port;
  const closed = createServer();
  await new Promise<void>((listening) => closed.listen(0, "127.0.0.1", listening));
  closedPort = (closed.address() as AddressInfo).port;
  await new Promise((done) => closed.close(done));
});

afterAll(async () => {
  await Promise.all(servers.map((s) => s.stop()));
  loader?.close();
  rmSync(root, { recursive: true, force: true });
});

async function running(server: Server) {
  return (await fetch(server.base + "/api/running")).json();
}

const post = (server: Server, action: string, params: Record<string, string>) =>
  fetch(`${server.base}/api/${action}?${new URLSearchParams(params)}`, { method: "POST", headers: { "X-Haul": "1" } });

async function refused(response: Response) {
  expect(response.status).toBe(409);
  expect((await response.json()).error).toBe("close the game first");
}

test("no game running answers no title and refuses nothing for it", async () => {
  const server = await start({});
  expect(await running(server)).toEqual({ titleId: null });
  const response = await post(server, "files/rename", { path: at("mnt/usb0/homebrew/Clair"), name: "Clair2" });
  expect(response.status).toBe(200);
  await post(server, "files/rename", { path: at("mnt/usb0/homebrew/Clair2"), name: "Clair" });
});

test("a folder game is pinned down by the mount on /system_ex/app, and only that copy runs", async () => {
  const server = await start(mounts(at("mnt/usb0/homebrew/Clair")));
  expect(await running(server)).toEqual({ titleId: "PPSA17599", path: at("mnt/usb0/homebrew/Clair"), installed: false });
  // The copy itself, anything inside it and any folder that holds it.
  await refused(await post(server, "move", { path: at("mnt/usb0/homebrew/Clair"), dest: at("data") }));
  await refused(await post(server, "files/move", { path: at("mnt/usb0/homebrew/Clair/eboot.bin"), dest: at("data") }));
  await refused(await post(server, "files/delete", { path: at("mnt/usb0/homebrew/Clair/eboot.bin") }));
  await refused(await post(server, "files/delete", { path: at("mnt/usb0/homebrew") }));
  await refused(await post(server, "files/rename", { path: at("mnt/usb0/homebrew"), name: "games" }));
  // A name that only starts the same isn't inside it.
  game("mnt/usb0/homebrew/Clair 2", "PPSA00001");
  expect((await post(server, "files/rename", { path: at("mnt/usb0/homebrew/Clair 2"), name: "Clair 3" })).status).toBe(200);
  // Copying only reads, and the other copy isn't running.
  expect((await post(server, "files/copy", { path: at("mnt/usb0/homebrew/Clair/eboot.bin"), dest: at("data") })).status).toBe(202);
  expect((await post(server, "files/rename", { path: at("data/homebrew/Clair"), name: "Clair B" })).status).toBe(200);
  await post(server, "files/rename", { path: at("data/homebrew/Clair B"), name: "Clair" });
});

test("an image or package game is pinned down by the loader's mounted entry, ahead of the loader's cache", async () => {
  const server = await start({ ...mounts("/data/krakencache/PPSA17599"), HAUL_LOADER_PORT: String(loaderPort) });
  expect(await running(server)).toEqual({ titleId: "PPSA17599", path: at("data/homebrew/Clair"), installed: false });
  await refused(await post(server, "files/delete", { path: at("data/homebrew/Clair") }));
  expect((await post(server, "files/rename", { path: at("mnt/usb0/homebrew/Clair"), name: "Clair B" })).status).toBe(200);
  await post(server, "files/rename", { path: at("mnt/usb0/homebrew/Clair B"), name: "Clair" });
});

test("when app0 isn't the loader's mount the installed copy runs, and nothing else is refused", async () => {
  const server = await start({ HAUL_RUNNING: "PPSA07631", HAUL_MOUNTS: "/mnt/sandbox/PPSA07631_000/app0=<src0>:/mnt/sandbox/pfsmnt/PPSA07631-app0" });
  expect(await running(server)).toEqual({ titleId: "PPSA07631", path: null, installed: true });
  // A folder copy of the same game isn't the one running.
  game("data/homebrew/Seven", "PPSA07631");
  expect((await post(server, "files/rename", { path: at("data/homebrew/Seven"), name: "Seven B" })).status).toBe(200);
  rmSync(at("data/homebrew/Seven B"), { recursive: true });
});

test("when the copy can't be pinned down every copy with the title ID counts", async () => {
  const server = await start({ HAUL_RUNNING: "PPSA17599" });
  expect(await running(server)).toEqual({ titleId: "PPSA17599", path: null, installed: false });
  await refused(await post(server, "files/rename", { path: at("data/homebrew/Clair"), name: "Clair B" }));
  await refused(await post(server, "files/delete", { path: at("mnt/usb0/homebrew/Clair/eboot.bin") }));
  expect((await post(server, "files/rename", { path: at("data/homebrew/Other"), name: "Other B" })).status).toBe(200);
  await post(server, "files/rename", { path: at("data/homebrew/Other B"), name: "Other" });
});

test("a copy the loader lists with no title ID (a ZSTD packed folder) is pinned down by its path, as Games does (#200)", async () => {
  const listed = loaderGames;
  loaderGames = [{ path: at("mnt/usb0/homebrew/Clair"), title_id: "", mounted: true }];
  try {
    const server = await start({ HAUL_RUNNING: "PPSA17599", HAUL_MOUNTS: `${APP0}=${SYSTEM_APP}`, HAUL_LOADER_PORT: String(loaderPort) });
    expect(await running(server)).toEqual({ titleId: "PPSA17599", path: at("mnt/usb0/homebrew/Clair"), installed: false });
    expect((await post(server, "files/rename", { path: at("data/homebrew/Clair"), name: "Clair B" })).status).toBe(200);
    await post(server, "files/rename", { path: at("data/homebrew/Clair B"), name: "Clair" });
  } finally {
    loaderGames = listed;
  }
});

test("with no mount to go by, the console's install runs when it's the title's only copy (#200)", async () => {
  const server = await start({ HAUL_RUNNING: "PPSA07631" });
  expect(await running(server)).toEqual({ titleId: "PPSA07631", path: null, installed: true });
});
