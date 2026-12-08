import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

// A stand-in for the console's game loader: answers POST /api/v1/games like the real API.
let loaderReply: { status: number; body: unknown };
let loader: HttpServer;
let server: Server;
let noLoader: Server;

beforeAll(async () => {
  loader = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/api/v1/games") return res.writeHead(404).end();
    res.writeHead(loaderReply.status, { "Content-Type": "application/json" }).end(JSON.stringify(loaderReply.body));
  });
  await new Promise<void>((listening) => loader.listen(0, "127.0.0.1", listening));
  const port = (loader.address() as AddressInfo).port;
  server = await startServer("", { HAUL_LOADER_PORT: String(port) });
  // A port nothing listens on: the loader isn't running.
  const closed = createServer();
  await new Promise<void>((listening) => closed.listen(0, "127.0.0.1", listening));
  const closedPort = (closed.address() as AddressInfo).port;
  await new Promise((done) => closed.close(done));
  noLoader = await startServer("", { HAUL_LOADER_PORT: String(closedPort) });
});

afterAll(async () => {
  await server?.stop();
  await noLoader?.stop();
  loader?.close();
});

const games = (...paths: string[]) => ({
  status: 0,
  count: paths.length,
  games: paths.map((path) => ({ path, runtime_path: "/mnt/sandbox/x", backport_path: "", title_id: "PPSA01234", installed: true, mounted: false })),
});

async function registered(path: string, on = server) {
  const response = await fetch(`${on.base}/api/loader?path=${encodeURIComponent(path)}`);
  expect(response.status).toBe(200);
  return (await response.json()).registered;
}

test("a game the loader lists is registered, and so is a folder holding one", async () => {
  loaderReply = { status: 200, body: games("/mnt/usb0/homebrew/Saros", "/mnt/ext1/Astro.exfat") };
  expect(await registered("/mnt/usb0/homebrew/Saros")).toBe(true);
  expect(await registered("/mnt/ext1/Astro.exfat")).toBe(true);
  expect(await registered("/mnt/usb0/homebrew")).toBe(true);
});

test("a game the loader doesn't list is not, even with a matching start", async () => {
  loaderReply = { status: 200, body: games("/mnt/usb0/homebrew/Saros") };
  expect(await registered("/mnt/usb0/homebrew/Sar")).toBe(false);
  expect(await registered("/mnt/usb0/homebrew/Saros 2")).toBe(false);
  expect(await registered("/data/Other")).toBe(false);
});

test("the loader's /user/data name for /data matches", async () => {
  loaderReply = { status: 200, body: games("/user/data/homebrew/Tool") };
  expect(await registered("/data/homebrew/Tool")).toBe(true);
});

test("an error from the loader, or no loader at all, means no warning", async () => {
  loaderReply = { status: 500, body: games("/mnt/usb0/homebrew/Saros") };
  expect(await registered("/mnt/usb0/homebrew/Saros")).toBe(false);
  expect(await registered("/mnt/usb0/homebrew/Saros", noLoader)).toBe(false);
});

test("needs a valid path", async () => {
  expect((await fetch(`${server.base}/api/loader`)).status).toBe(400);
  expect((await fetch(`${server.base}/api/loader?path=relative`)).status).toBe(400);
});

test("Haul's log gets the loader's answer only when it changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "haul-loader-"));
  mkdirSync(join(root, "data"));
  const logged = await startServer(root, { HAUL_LOADER_PORT: String((loader.address() as AddressInfo).port) });
  const answers = () => readFileSync(join(root, "data/haul/log"), "utf8").split("\n").filter((line) => line.includes(" loader: ")).map((line) => line.slice(20));
  try {
    const ask = () => registered(join(root, "data"), logged);
    const list = games("/data/A", "/data/B");
    loaderReply = { status: 200, body: list };
    await ask();
    await ask();
    list.games[1].mounted = true;
    await ask();
    loaderReply = { status: 500, body: {} };
    await ask();
    await ask();
    expect(answers()).toEqual(["loader: 2 games, 0 mounted", "loader: 2 games, 1 mounted", "loader: not answering"]);
  } finally {
    await logged.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
