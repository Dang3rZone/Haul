import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { startServer, type Server } from "./server";

// Reclaim's Uninstall (#68). The Linux build's stand-in for the console's call removes the install folder and the
// appmeta it is given and notes the title ID in HAUL_UNINSTALL.
const ID = "PPSA25414";
const RUNNING = "PPSA00009";
let root: string;
let calls: string;
let server: Server;

const at = (path: string) => join(root, path);
function file(path: string, content = "") {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), content);
}
const install = (drive: string, titleId = ID, category = 0) => {
  file(`${drive}user/app/${titleId}/app.pkg`, "pkg");
  file(`${drive}user/app/${titleId}/app.json`, "{}");
  // An M.2 install keeps its appmeta on internal storage.
  file(`user/appmeta/${titleId}/param.json`, JSON.stringify({ titleId, applicationCategoryType: category }));
};
const post = async (route: string, query: Record<string, string>) => {
  const res = await fetch(`${server.base}/api/${route}?${new URLSearchParams(query)}`, { method: "POST", headers: { "X-Haul": "1" } });
  return { status: res.status, body: await res.json() };
};
const uninstall = (id: string) => post("uninstall", { id });
const called = () => (existsSync(calls) ? readFileSync(calls, "utf8") : "");

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-installs-"));
  calls = join(root, "calls");
  mkdirSync(at("mnt/ext1"), { recursive: true });
  mkdirSync(at("mnt/usb0"), { recursive: true });
  mkdirSync(at("data"), { recursive: true });
  server = await startServer(root, { HAUL_UNINSTALL: calls, HAUL_RUNNING: RUNNING, HAUL_SLOW_COPY: "20" });
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  for (const dir of ["user", "mnt/ext1/user", "mnt/usb0/user", "calls"]) rmSync(at(dir), { recursive: true, force: true });
  mkdirSync(at("user"));
});

test("an M.2 install goes with its appmeta, and the title's empty app folders on every drive go after it", async () => {
  install("mnt/ext1/");
  mkdirSync(at(`user/app/${ID}`), { recursive: true });
  mkdirSync(at(`mnt/usb0/user/app/${ID}`), { recursive: true });
  expect(await uninstall(ID)).toEqual({ status: 200, body: {} });
  expect(called()).toBe(`${ID}\n`);
  for (const gone of [`mnt/ext1/user/app/${ID}`, `user/appmeta/${ID}`, `user/app/${ID}`, `mnt/usb0/user/app/${ID}`]) {
    expect(existsSync(at(gone)), gone).toBe(false);
  }
  const log = await (await fetch(server.base + "/api/log")).text();
  expect(log).toContain(`uninstall ${ID}: install on M.2 SSD removed, 2 empty app folders removed`);
});

test("a title folder with anything inside stays", async () => {
  install("mnt/ext1/");
  file(`user/app/${ID}/sce_sys/icon0.png`, "png");
  expect((await uninstall(ID)).status).toBe(200);
  expect(existsSync(at(`user/app/${ID}/sce_sys/icon0.png`))).toBe(true);
});

test("never anything but an installed game, the running one or one a task uses", async () => {
  install("", "NPXS40001");
  install("", "HAUL00001");
  install("", "PPSA00002", 65536);
  install("", RUNNING);
  install("mnt/ext1/");
  truncateSync(at(`mnt/ext1/user/app/${ID}/app.pkg`), 512 * 1024 ** 2);
  file("user/app/PPSA00003/sce_sys/icon0.png", "a loader's stub, no app.pkg");
  for (const id of ["NPXS40001", "HAUL00001", "PPSA00002", "../x", ""]) expect((await uninstall(id)).status, id).toBe(403);
  expect(await uninstall("PPSA00003")).toEqual({ status: 404, body: { error: "not installed" } });
  expect(await uninstall(RUNNING)).toEqual({ status: 409, body: { error: "close the game first" } });
  const copy = await post("files/copy", { path: at(`mnt/ext1/user/app/${ID}/app.pkg`), dest: at("mnt/usb0") });
  expect(copy.status).toBe(202);
  expect(await uninstall(ID)).toEqual({ status: 409, body: { error: "in use by another task" } });
  await post("tasks/cancel", { id: String(copy.body.id) });
  expect(called()).toBe("");
});
