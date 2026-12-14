import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { startServer, type Server } from "./server";

// A stand-in for the payload manager's local API: answers each call from `answers`, and records them.
type Call = { method: string; url: string; header: string | undefined };
let answers: Record<string, { status?: number; body: unknown }>;
let calls: Call[];
let manager: HttpServer;
let server: Server;
let noManager: Server;
let root: string;
let current: string;

const ok = (body: object) => ({ body: { ok: true, ...body } });
const info = ok({ version: "0.6.6", api: 1, enabled: true });
const repo = { slot: "repo/haul@1", kind: "repo", installed_version: "0.3.3", latest_version: "99.0.0", update_available: true, updatable: true, stale: false };
const local = { slot: "local/haul", kind: "local", installed_version: "", update_available: false, updatable: false, reason: "local_slot" };

beforeAll(async () => {
  manager = createServer((req, res) => {
    calls.push({ method: req.method!, url: req.url!, header: req.headers["x-pldmgr-request"] as string | undefined });
    const answer = answers[`${req.method} ${req.url!.split("?")[0]}`];
    if (!answer) return res.writeHead(404).end();
    res.writeHead(answer.status ?? 200, { "Content-Type": "application/json" }).end(JSON.stringify(answer.body));
  });
  await new Promise<void>((listening) => manager.listen(0, "127.0.0.1", listening));
  root = mkdtempSync(join(tmpdir(), "haul-update-"));
  for (const dir of ["user", "data", "mnt/usb0"]) mkdirSync(join(root, dir), { recursive: true });
  server = await startServer(root, { HAUL_MANAGER_PORT: String((manager.address() as AddressInfo).port), HAUL_SLOW_COPY: "20" });
  current = (await (await fetch(server.base + "/api/version")).json()).version;
  // A port nothing listens on: no payload manager.
  const closed = createServer();
  await new Promise<void>((listening) => closed.listen(0, "127.0.0.1", listening));
  const closedPort = (closed.address() as AddressInfo).port;
  await new Promise((done) => closed.close(done));
  noManager = await startServer(root, { HAUL_MANAGER_PORT: String(closedPort) });
});

afterAll(async () => {
  await server?.stop();
  await noManager?.stop();
  manager?.close();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  calls = [];
  answers = {
    "GET /api/v1/info": info,
    "GET /api/v1/status": ok({ id: "haul", installed: true, slots: [local, repo] }),
    "POST /api/v1/update": ok({ updated: true, slot: "repo/haul@2", previous_version: "0.3.3", version: "v99.0.0" }),
    "POST /api/v1/launch": ok({ slot: "repo/haul@2", version: "v99.0.0" }),
  };
});

const update = (on = server) => fetch(`${on.base}/api/update`, { method: "POST", headers: { "X-Haul": "1" } });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("refreshes the catalog, updates the copy installed from its source and starts it after the reply", async () => {
  const response = await update();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ version: "99.0.0" });
  expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
    "GET /api/v1/info",
    "GET /api/v1/status?id=haul&refresh=1",
    "POST /api/v1/update?slot=repo/haul@1",
  ]);
  await wait(1500);
  // Launched by the slot the update answered with, which can change.
  expect(calls.at(-1)).toEqual({ method: "POST", url: "/api/v1/launch?slot=repo/haul@2", header: "1" });
  expect(calls.filter((c) => c.method === "POST").every((c) => c.header === "1")).toBe(true);
  expect(readFileSync(join(root, "data/haul/log"), "utf8")).toContain(` update ${current} -> 99.0.0: starting it\n`);
});

test("a copy updated before still starts when it's newer than the running Haul", async () => {
  answers["POST /api/v1/update"] = ok({ updated: false, slot: "repo/haul@1", version: "99.0.0" });
  expect((await update()).status).toBe(200);
  await wait(1500);
  expect(calls.at(-1)?.url).toBe("/api/v1/launch?slot=repo/haul@1");
});

async function refused(error: string, on = server) {
  const response = await update(on);
  expect(response.status).toBe(409);
  expect((await response.json()).error).toBe(error);
  await wait(1500);
  expect(calls.some((c) => c.url.startsWith("/api/v1/launch"))).toBe(false);
}

test("nothing newer than the running Haul starts nothing: the manager hasn't seen the new version", async () => {
  answers["POST /api/v1/update"] = ok({ updated: false, slot: "repo/haul@1", version: current });
  await refused("the payload manager hasn't seen the new version yet. Try again in a few minutes");
});

test.each([
  ["an API level below 1", { info: ok({ version: "0.6.0", api: 0, enabled: true }) }, "this payload manager is too old to update Haul"],
  ["the API turned off", { info: ok({ version: "0.6.6", api: 1, enabled: false }) }, "turn on the API in the payload manager's settings"],
  ["only an uploaded copy", { status: ok({ slots: [local] }) }, "this copy of Haul wasn't installed from its source in the payload manager"],
  ["a stale catalog", { status: ok({ slots: [{ ...repo, stale: true }] }) }, "the payload manager couldn't check for a new version. Try again later"],
  [
    "a failed download",
    { update: { status: 502, body: { ok: false, error: "download_failed", message: "Couldn't download the payload." } } },
    "the payload manager said: Couldn't download the payload.",
  ],
])("%s is refused with why", async (_, change, error) => {
  if ("info" in change) answers["GET /api/v1/info"] = change.info;
  if ("status" in change) answers["GET /api/v1/status"] = change.status;
  if ("update" in change) answers["POST /api/v1/update"] = change.update;
  await refused(error);
});

test("no payload manager is refused with why", async () => {
  await refused("the payload manager isn't answering", noManager);
});

test("a running task is refused before asking the manager, since the new Haul stops this one", async () => {
  writeFileSync(join(root, "data/Big.exfat"), "");
  truncateSync(join(root, "data/Big.exfat"), 512 * 1024 ** 2);
  const params = new URLSearchParams({ path: join(root, "data/Big.exfat"), dest: join(root, "mnt/usb0") });
  const task = await (await fetch(`${server.base}/api/move?${params}`, { method: "POST", headers: { "X-Haul": "1" } })).json();
  try {
    await refused("wait for the tasks to finish, then update");
    expect(calls).toEqual([]);
  } finally {
    await fetch(`${server.base}/api/tasks/cancel?id=${task.id}`, { method: "POST", headers: { "X-Haul": "1" } });
  }
});
