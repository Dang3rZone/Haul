import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;
let root: string;
const DB = "system_data/priv/mms/app.db";
const USER = "394294359"; // 0x17807457, the signed-in user

function file(path: string, content: string | Buffer = "") {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

const param = (id: string) => `{ "titleId": "${id}", "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "${id}" } } }`;
type Played = { titleId: string; lastPlayed?: string; playTime?: number };
const games = async (s = server) => (await (await fetch(s.base + "/api/games")).json()).games as Played[];
const lastPlayed = async () => Object.fromEntries((await games()).map((g) => [g.titleId, g.lastPlayed ?? null]));
const playTime = async (s = server) => Object.fromEntries((await games(s)).map((g) => [g.titleId, g.playTime ?? null]));

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-played-"));
  mkdirSync(join(root, "user"));
  file("data/homebrew/Folder/sce_sys/param.json", param("PPSA01111"));
  file("data/homebrew/Never/sce_sys/param.json", param("PPSA02222"));
  file("data/homebrew/PPSA03333.pkg");
  // The signed-in user's table, big enough for interior pages, with rows that spill into overflow pages, and columns
  // in another order than the console's. Then another user's table.
  mkdirSync(dirname(join(root, DB)), { recursive: true });
  const db = new DatabaseSync(join(root, DB));
  db.exec(`CREATE TABLE tbl_version(version INT);
    CREATE TABLE tbl_iconinfo_0${USER}("playedTimeOnConsole" INTEGER DEFAULT 0, note TEXT DEFAULT 'a, b', titleId TEXT NOT NULL,
      lastAccessTime TEXT, lastPlayedDate TEXT, PRIMARY KEY(titleId));
    CREATE TABLE tbl_iconinfo_0394294358(titleId TEXT, playedTimeOnConsole INTEGER, lastPlayedDate TEXT);`);
  const add = db.prepare(`INSERT INTO tbl_iconinfo_0${USER} VALUES (?, ?, ?, ?, ?)`);
  // One transaction: a commit per row syncs the disk each time, which took over 10 s on CI.
  db.exec("BEGIN");
  for (let i = 0; i < 3000; i++) add.run(0, "x".repeat(i % 50 ? 40 : 6000), `CUSA${String(i).padStart(5, "0")}`, "2026-11-01 08:00:00.000", null);
  add.run(52403, null, "PPSA01111", "2026-11-27 18:20:00.000", "2026-11-27 18:01:41.970");
  add.run(7200, null, "PPSA03333", "2026-12-13 10:41:39.971", "2026-12-13 10:32:40.847");
  // Registered but never played: the console only touched its access time.
  add.run(0, null, "PPSA02222", "2026-12-10 09:40:29.950", null);
  db.exec("COMMIT");
  db.exec("INSERT INTO tbl_iconinfo_0394294358 VALUES ('PPSA02222', 999, '2026-12-01 09:00:00.000')");
  db.close();
  server = await startServer(root, { HAUL_USER: USER });
});

afterAll(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

test("each game has when the signed-in user last played it, and a game only registered has none", async () => {
  expect(await lastPlayed()).toEqual({ PPSA01111: "2026-11-27 18:01:41.970", PPSA02222: null, PPSA03333: "2026-12-13 10:32:40.847" });
});

test("each game has how long the signed-in user played it, and nothing when nobody is signed in", async () => {
  expect(await playTime()).toEqual({ PPSA01111: 52403, PPSA02222: null, PPSA03333: 7200 });
  const nobody = await startServer(root, { HAUL_USER: "0" });
  expect(await playTime(nobody)).toEqual({ PPSA01111: null, PPSA02222: null, PPSA03333: null });
  expect(Object.values(Object.fromEntries((await games(nobody)).map((g) => [g.titleId, g.lastPlayed ?? null])))).toEqual([null, null, null]);
  await nobody.stop();
});

test("a database that can't be read leaves the games without it", async () => {
  writeFileSync(join(root, DB), Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.alloc(8192, 0xff)]));
  expect(await lastPlayed()).toEqual({ PPSA01111: null, PPSA02222: null, PPSA03333: null });
});
