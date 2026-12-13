import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;
let root: string;
const DB = "system_data/priv/mms/appinfo.db";

function file(path: string, content: string | Buffer = "") {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

const param = (id: string) => `{ "titleId": "${id}", "localizedParameters": { "defaultLanguage": "en-US", "en-US": { "titleName": "${id}" } } }`;
const games = async () => (await (await fetch(server.base + "/api/games")).json()).games as { titleId: string; lastPlayed?: string }[];
const lastPlayed = async () => Object.fromEntries((await games()).map((g) => [g.titleId, g.lastPlayed ?? null]));

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-played-"));
  mkdirSync(join(root, "user"));
  file("data/homebrew/Folder/sce_sys/param.json", param("PPSA01111"));
  file("data/homebrew/Never/sce_sys/param.json", param("PPSA02222"));
  file("data/homebrew/PPSA03333.pkg");
  // The console's own table, big enough for interior pages, with rows that spill into overflow pages.
  mkdirSync(dirname(join(root, DB)), { recursive: true });
  const db = new DatabaseSync(join(root, DB));
  db.exec("CREATE TABLE tbl_version(version INT); CREATE TABLE tbl_appinfo(titleId TEXT NOT NULL,metaDataId TEXT,key INT NOT NULL,val,PRIMARY KEY(titleId, metaDataId, key));");
  const add = db.prepare("INSERT INTO tbl_appinfo VALUES (?, ?, ?, ?)");
  // One transaction: a commit per row syncs the disk each time, which took over 10 s on CI.
  db.exec("BEGIN");
  for (let i = 0; i < 3000; i++) {
    const id = `CUSA${String(i).padStart(5, "0")}`;
    add.run(id, "prior:internal:0", "AGE_LEVEL", "x".repeat(i % 50 ? 40 : 6000));
    add.run(id, "prior:internal:0", "#_size", i * 1000);
  }
  add.run("PPSA01111", "prior", "#_last_access_time", "2026-11-27 18:01:41.970");
  add.run("PPSA01111", "prior:internal:0", "#_last_access_time_17807457", "2026-11-27 18:01:41.970");
  add.run("PPSA03333", "prior", "#_last_access_time", "2026-12-13 10:41:39.971");
  add.run("PPSA02222", "prior", "#_last_access_time_17807457", "2026-12-01 09:00:00.000");
  db.exec("COMMIT");
  db.close();
  server = await startServer(root);
});

afterAll(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

test("each game has when the console last played it, from its app database", async () => {
  expect(await lastPlayed()).toEqual({ PPSA01111: "2026-11-27 18:01:41.970", PPSA02222: null, PPSA03333: "2026-12-13 10:41:39.971" });
});

test("a database that can't be read leaves the games without it", async () => {
  writeFileSync(join(root, DB), Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.alloc(8192, 0xff)]));
  expect(await lastPlayed()).toEqual({ PPSA01111: null, PPSA02222: null, PPSA03333: null });
});
