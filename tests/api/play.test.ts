import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

// The Linux build's stand-in for the console's launch call notes each title ID in the file HAUL_LAUNCH names and
// answers HAUL_LAUNCH_CODE (hex). HAUL_RUNNING is the running title ID.
let root: string;
let loader: HttpServer;
let loaderPort: number;
let closedPort: number;
const servers: Server[] = [];
const launches = () => join(root, "launches");

async function start(env: Record<string, string> = {}) {
  rmSync(launches(), { force: true });
  const server = await startServer(root, { HAUL_LOADER_PORT: String(closedPort), HAUL_LAUNCH: launches(), ...env });
  servers.push(server);
  return server;
}

async function play(server: Server, query: string) {
  const res = await fetch(`${server.base}/api/play?${query}`, { method: "POST", headers: { "X-Haul": "1" } });
  return { status: res.status, body: await res.json() };
}

const launched = () => (existsSync(launches()) ? readFileSync(launches(), "utf8").split("\n").filter(Boolean) : []);
const lastPlayLine = async (server: Server) => (await (await fetch(server.base + "/api/log")).text()).split("\n").filter((l) => l.includes(" play ")).pop();

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-launchtest-"));
  for (const dir of ["user", "data"]) mkdirSync(join(root, dir), { recursive: true });
  loader = createServer((_, res) => res.end('{"status":0,"count":0,"games":[]}'));
  await new Promise<void>((done) => loader.listen(0, "127.0.0.1", done));
  loaderPort = (loader.address() as AddressInfo).port;
  const closed = createServer();
  await new Promise<void>((done) => closed.listen(0, "127.0.0.1", done));
  closedPort = (closed.address() as AddressInfo).port;
  await new Promise((done) => closed.close(done));
});

afterAll(async () => {
  await Promise.all(servers.map((s) => s.stop()));
  await new Promise((done) => loader.close(done));
  rmSync(root, { recursive: true, force: true });
});

test("starts a game by its title ID and logs it", async () => {
  const server = await start();
  expect(await play(server, "id=PPSA22327")).toEqual({ status: 200, body: { started: true } });
  expect(launched()).toEqual(["PPSA22327"]);
  expect(await lastPlayLine(server)).toMatch(/play PPSA22327: started$/);
});

test("refuses what isn't a game's title ID, Haul's own tile and system apps", async () => {
  const server = await start();
  for (const id of ["PPSA2232", "ppsa22327", "PPSA223270", "HAUL00001", "NPXS40028"]) {
    expect((await play(server, `id=${id}`)).status).toBe(400);
  }
  expect((await play(server, "")).status).toBe(400);
  expect(launched()).toEqual([]);
});

test("asks first while another game runs, and replace=1 closes it", async () => {
  const server = await start({ HAUL_RUNNING: "PPSA20800" });
  expect(await play(server, "id=PPSA22327")).toEqual({ status: 409, body: { error: "another game is running", titleId: "PPSA20800" } });
  expect(launched()).toEqual([]);
  expect(await play(server, "id=PPSA22327&replace=1")).toEqual({ status: 200, body: { started: true } });
  expect(launched()).toEqual(["PPSA22327"]);
  expect((await play(server, "id=PPSA20800")).body).toEqual({ error: "already running" });
});

test("the console's answer with another game running counts as started after the confirm", async () => {
  const server = await start({ HAUL_RUNNING: "PPSA20800", HAUL_LAUNCH_CODE: "80940010" });
  expect((await play(server, "id=PPSA22327&replace=1")).status).toBe(200);
});

test("says why a launch failed", async () => {
  const cases: [string, number, string][] = [
    ["80940033", 409, "waiting for the loader"],
    ["80940031", 404, "the console has no game with this title ID"],
    ["8094000c", 409, "already running"],
    ["80940010", 500, "couldn't start it (0x80940010)"],
    ["80020010", 500, "couldn't start it (0x80020010)"],
  ];
  for (const [code, status, error] of cases) {
    const server = await start({ HAUL_LAUNCH_CODE: code });
    expect(await play(server, "id=PPSA99058")).toEqual({ status, body: { error } });
    expect(await lastPlayLine(server)).toMatch(new RegExp(`play PPSA99058: ${error.replace(/[()]/g, "\\$&")}$`));
  }
});

test("the games list says whether a loader answered", async () => {
  const none = await start();
  expect((await (await fetch(none.base + "/api/games")).json()).loader).toBe(false);
  const answering = await start({ HAUL_LOADER_PORT: String(loaderPort) });
  expect((await (await fetch(answering.base + "/api/games")).json()).loader).toBe(true);
});
