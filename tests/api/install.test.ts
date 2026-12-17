import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { startServer, type Server } from "./server";
import { fpkg, sfo } from "./sfo";

// Installing a .pkg (#250). The Linux build's stand-in for the console's installer notes the link it's given in
// HAUL_INSTALL, and the tests read that link the way the console does, then write the install's app.pkg.
const ID = "PPSA25414";
const RUNNING = "PPSA00009";
let root: string;
let calls: string;
let server: Server;

const at = (path: string) => join(root, path);
function file(path: string, content: Buffer | string = "") {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), content);
}
const param = (titleId: string, version = "01.000.000") =>
  JSON.stringify({ titleId, contentVersion: version, defaultLanguage: "en-US", localizedParameters: { "en-US": { titleName: "Nine Sols" } } });
// A PS5 game package with 3 MB of body, so the console's reads come in pieces.
const game = (titleId = ID, version?: string) =>
  Buffer.concat([fpkg(`JP4443-${titleId}_00-NINESOLS00000000`, 0x1a, true, [{ id: 0x2000, data: param(titleId, version) }]), Buffer.alloc(3 << 20, 7)]);
const pkgPath = (name = `${ID}.pkg`) => at(`mnt/usb0/${name}`);
const install = (path: string) => fetch(`${server.base}/api/install?${new URLSearchParams({ path })}`, { method: "POST", headers: { "X-Haul": "1" } });
const read = (range: string) => fetch(`${server.base}/api/install/pkg`, { headers: { Range: range } });
type Task = { id: number; kind: string; state: string; done: number; total: number; error: string | null };
const task = async (id: number): Promise<Task> => (await (await fetch(`${server.base}/api/tasks`)).json()).tasks.find((t: Task) => t.id === id);
async function finished(id: number) {
  await expect.poll(async () => (await task(id)).state, { timeout: 8000 }).not.toMatch(/queued|running/);
  return task(id);
}
async function started(path: string) {
  const res = await install(path);
  expect(res.status).toBe(202);
  const { id } = await res.json();
  await expect.poll(() => (existsSync(calls) ? readFileSync(calls, "utf8") : "")).toBe(`${server.base}/api/install/pkg\n`);
  return id as number;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-pkginstall-"));
  calls = join(root, "calls");
  for (const dir of ["data", "mnt/ext1", "mnt/usb0"]) mkdirSync(at(dir), { recursive: true });
  server = await startServer(root, { HAUL_INSTALL: calls, HAUL_RUNNING: RUNNING, HAUL_INSTALL_STALL: "2" });
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  for (const dir of ["user", "mnt/ext1/user", "mnt/usb0", "calls"]) rmSync(at(dir), { recursive: true, force: true });
  mkdirSync(at("user"));
  file(`mnt/usb0/${ID}.pkg`, game());
});

test("the console reads the package through Haul's link in ranges, and the install ends when its app.pkg appears", async () => {
  const id = await started(pkgPath());
  const whole = readFileSync(pkgPath());
  const tail = await read(`bytes=${whole.length - 100}-`);
  expect(tail.status).toBe(206);
  expect(tail.headers.get("content-range")).toBe(`bytes ${whole.length - 100}-${whole.length - 1}/${whole.length}`);
  expect(Buffer.from(await tail.arrayBuffer())).toEqual(whole.subarray(-100));
  const parts: Buffer[] = [];
  for (let from = 0; from < whole.length; from += 1 << 20) {
    const res = await read(`bytes=${from}-${Math.min(from + (1 << 20), whole.length) - 1}`);
    parts.push(Buffer.from(await res.arrayBuffer()));
  }
  expect(Buffer.concat(parts)).toEqual(whole);
  // Every byte served, still short of the end until the console writes app.pkg.
  await expect.poll(async () => (await task(id)).done).toBe(whole.length - 1);
  expect(await task(id)).toMatchObject({ kind: "install", state: "running", total: whole.length });
  file(`mnt/ext1/user/app/${ID}/app.pkg`, "installed");
  expect(await finished(id)).toMatchObject({ state: "done", done: whole.length, error: null });
  expect((await read("bytes=0-9")).status).toBe(404);
});

test("refused: DLC, updates, what isn't a game package or isn't on a game drive, the running game, the same version and no room", async () => {
  file("mnt/usb0/dlc.pkg", fpkg("UP9000-PPSA01521_00-HORIZONDLC000000", 0x21, true));
  file("mnt/usb0/update.pkg", fpkg("UP9000-CUSA00694_00-JOURNEYUPD000000", 0x1a, false, [{ id: 0x1000, data: sfo({ CATEGORY: "gp", TITLE_ID: "CUSA00694" }) }]));
  file("mnt/usb0/junk.pkg", "not a package");
  file("mnt/usb0/deep/PPSA25414.pkg", game());
  file("mnt/usb0/running.pkg", game(RUNNING));
  file("mnt/usb0/huge.pkg", game("PPSA01234"));
  truncateSync(pkgPath("huge.pkg"), 2 ** 43);
  const expected: [string, number, string][] = [
    ["dlc.pkg", 403, "DLC and updates can't be installed yet"],
    ["update.pkg", 403, "DLC and updates can't be installed yet"],
    ["junk.pkg", 400, "not a game package"],
    ["deep/PPSA25414.pkg", 403, "not a package on a game drive or in the library"],
    ["running.pkg", 409, "close the game first"],
    ["huge.pkg", 507, "not enough space"],
  ];
  for (const [name, status, error] of expected) {
    const res = await install(pkgPath(name));
    expect([name, res.status, (await res.json()).error]).toEqual([name, status, error]);
  }
  // Installed in the same version, written another way. A newer package is taken.
  file(`user/app/${ID}/app.pkg`, "installed");
  file(`user/appmeta/${ID}/param.json`, param(ID, "1.0"));
  expect((await install(pkgPath())).status).toBe(409);
  file(`mnt/usb0/${ID}.pkg`, game(ID, "01.001.000"));
  const id = await started(pkgPath());
  await (await fetch(`${server.base}/api/tasks/cancel?id=${id}`, { method: "POST", headers: { "X-Haul": "1" } })).text();
  await finished(id);
});

test("while it runs the package can be downloaded but not deleted, Haul can't quit, and Cancel stops serving it", async () => {
  const id = await started(pkgPath());
  const post = (path: string) => fetch(`${server.base}${path}`, { method: "POST", headers: { "X-Haul": "1" } });
  expect((await fetch(`${server.base}/api/files/download?${new URLSearchParams({ path: pkgPath() })}`, { headers: { Range: "bytes=0-0" } })).status).toBe(206);
  expect((await post(`/api/files/delete?${new URLSearchParams({ path: pkgPath() })}`)).status).toBe(409);
  expect((await post("/api/quit")).status).toBe(409);
  expect((await read("bytes=0-9")).status).toBe(206);
  expect((await post(`/api/tasks/cancel?id=${id}`)).status).toBe(200);
  expect(await finished(id)).toMatchObject({ state: "canceled", error: null });
  expect((await read("bytes=0-9")).status).toBe(404);
});

test("an install the console stops asking for fails", async () => {
  const id = await started(pkgPath());
  expect(await finished(id)).toMatchObject({ state: "failed", error: "the console stopped reading the package" });
});

test("a refusal from the console's call fails the install with its code", async () => {
  const refusing = await startServer(root, { HAUL_INSTALL_CODE: "80b22404" });
  try {
    const res = await fetch(`${refusing.base}/api/install?${new URLSearchParams({ path: pkgPath() })}`, { method: "POST", headers: { "X-Haul": "1" } });
    const { id } = await res.json();
    await expect
      .poll(async () => (await (await fetch(`${refusing.base}/api/tasks`)).json()).tasks.find((t: Task) => t.id === id), { timeout: 5000 })
      .toMatchObject({ state: "failed", error: "the console refused it (0x80b22404)" });
  } finally {
    await refusing.stop();
  }
});
