import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { crc32 } from "node:zlib";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;
let root: string;
const game = "data/Pack Game";
const shelf = "data/.Pack Game.languages";
const CHUNK = 262144;

const at = (path: string) => join(root, path);
const write = (path: string, content: string | Buffer) => {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), content);
};

/** Every file below `dir`, by path. */
function files(dir: string): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  const walk = (d: string) =>
    readdirSync(d, { withFileTypes: true }).forEach((e) =>
      e.isDirectory() ? walk(join(d, e.name)) : (out[relative(dir, join(d, e.name))] = readFileSync(join(d, e.name))),
    );
  walk(dir);
  return out;
}

const fold = (path: string) => Buffer.from(path.replace(/\\/g, "/").toLowerCase());
const fnv = (bytes: Buffer, basis: bigint) => {
  let h = basis;
  for (const b of bytes) h = ((h ^ BigInt(b)) * 1099511628211n) & 0xffffffffffffffffn;
  return h || 1n;
};

/** A zstd pack set of raw chunks (codec 0) in two volumes, written into `dir`. */
function pack(dir: string, packed: [string, Buffer][]) {
  const records = Buffer.alloc(32 * packed.length);
  const chunks: bigint[] = [];
  const volumes: Buffer[][] = [[Buffer.alloc(64)], [Buffer.alloc(64)]];
  const sizes = [64, 64];
  packed.forEach(([path, data], i) => {
    const vol = i < packed.length / 2 ? 0 : 1;
    records.writeBigUInt64LE(fnv(Buffer.from(path), 14695981039346656037n), i * 32);
    records.writeBigUInt64LE(BigInt(data.length), i * 32 + 8);
    records.writeUInt32LE(chunks.length, i * 32 + 16);
    records.writeUInt32LE(packed.slice(0, i).reduce((n, [p]) => n + p.length, 0), i * 32 + 20);
    records.writeUInt16LE(path.length, i * 32 + 24);
    for (let c = 0; c < data.length; c += CHUNK) {
      const part = data.subarray(c, c + CHUNK);
      chunks.push(BigInt(sizes[vol]) | (BigInt(vol) << 32n) | (BigInt(part.length - 1) << 44n));
      volumes[vol].push(part);
      sizes[vol] += part.length;
    }
  });
  const id = Buffer.from("0123456789abcdef");
  volumes.forEach((parts, v) => {
    const h = parts[0];
    h.write("AMPRZDT1");
    [1, 64, v, 2].forEach((n, i) => h.writeUInt32LE(n, 8 + 4 * i));
    id.copy(h, 24);
    h.writeBigUInt64LE(BigInt(sizes[v] - 64), 40);
    h.writeUInt32LE(crc32(h), 60);
    write(`${dir}/ampr_zstd-00${v}.pak`, Buffer.concat(parts));
  });
  const table = Buffer.alloc(8 * chunks.length);
  chunks.forEach((c, i) => table.writeBigUInt64LE(c, i * 8));
  const vols = Buffer.alloc(16);
  sizes.forEach((s, i) => vols.writeBigUInt64LE(BigInt(s), i * 8));
  const strings = Buffer.from(packed.map(([p]) => p).join(""));
  const header = Buffer.alloc(128);
  header.write("AMPRZPK1");
  header.writeUInt32LE(1, 8);
  header.writeUInt32LE(128, 12);
  header[16] = 18;
  header[17] = 5;
  header.writeUInt32LE(2, 20);
  id.copy(header, 24);
  const offs = [packed.length, chunks.length, 128, 128 + records.length, 128 + records.length + table.length];
  offs.push(offs[4] + vols.length, strings.length, packed.reduce((n, [, d]) => n + d.length, 0));
  offs.forEach((v, i) => header.writeBigUInt64LE(BigInt(v), 40 + 8 * i));
  const body = Buffer.concat([records, table, vols, strings]);
  header.writeUInt32LE(crc32(header), 116); // bytes 112 to 120 still zero
  header.writeUInt32LE(crc32(body), 112);
  write(`${dir}/ampr_zstd.index`, Buffer.concat([header, body]));
}

/** ampr_emu.index (AMPRIDX3) listing `paths` under /app0/. */
function emuIndex(paths: string[]) {
  const full = paths.map((p) => `/app0/${p}`).sort((a, b) => Buffer.compare(fold(a), fold(b)));
  const blob = Buffer.from(full.map((p) => p + "\0").join(""));
  const records = Buffer.alloc(24 * full.length);
  let off = 0;
  full.forEach((p, i) => {
    records.writeUInt32LE(off, i * 24);
    records.writeUInt32LE(p.length, i * 24 + 4);
    records.writeBigUInt64LE(BigInt(i + 1), i * 24 + 8);
    off += p.length + 1;
  });
  let slotCount = 2;
  while (slotCount < full.length * 2) slotCount *= 2;
  const slotsAt = Math.ceil((48 + records.length + blob.length) / 8) * 8;
  const out = Buffer.alloc(slotsAt + slotCount * 16);
  out.write("AMPRIDX3");
  out.writeUInt32LE(3, 8);
  out.writeUInt32LE(24, 12);
  out.writeBigUInt64LE(BigInt(full.length), 16);
  out.writeBigUInt64LE(BigInt(blob.length), 24);
  out.writeBigUInt64LE(BigInt(slotsAt), 32);
  out.writeUInt32LE(16, 40);
  out.writeUInt32LE(slotCount, 44);
  records.copy(out, 48);
  blob.copy(out, 48 + records.length);
  full.forEach((p, i) => {
    const h = fnv(fold(p), 1469598103934665603n);
    let pos = Number(h & BigInt(slotCount - 1));
    while (out.readUInt32LE(slotsAt + pos * 16 + 8)) pos = (pos + 1) % slotCount;
    out.writeBigUInt64LE(h, slotsAt + pos * 16);
    out.writeUInt32LE(i + 1, slotsAt + pos * 16 + 8);
  });
  return out;
}

/** The files an ampr_emu.index lists, each found through its hash slots, with their sizes. */
function readEmu(b: Buffer) {
  expect(b.subarray(0, 8).toString()).toBe("AMPRIDX3");
  const count = Number(b.readBigUInt64LE(16));
  const pathsAt = 48 + count * 24;
  const slotsAt = Number(b.readBigUInt64LE(32));
  const slotCount = b.readUInt32LE(44);
  expect(slotsAt % 8).toBe(0);
  expect(slotsAt).toBeGreaterThanOrEqual(pathsAt + Number(b.readBigUInt64LE(24)));
  expect(b.length).toBe(slotsAt + slotCount * 16);
  const out: Record<string, number> = {};
  for (let i = 0; i < count; i++) {
    const off = b.readUInt32LE(48 + i * 24);
    const path = b.subarray(pathsAt + off, pathsAt + off + b.readUInt32LE(52 + i * 24)).toString();
    const h = fnv(fold(path), 1469598103934665603n);
    let pos = Number(h & BigInt(slotCount - 1));
    while (b.readUInt32LE(slotsAt + pos * 16 + 8) !== i + 1) {
      expect(b.readUInt32LE(slotsAt + pos * 16 + 8)).not.toBe(0);
      pos = (pos + 1) % slotCount;
    }
    expect(b.readBigUInt64LE(slotsAt + pos * 16)).toBe(h);
    out[path] = Number(b.readBigUInt64LE(56 + i * 24));
  }
  return out;
}

/** The files a pack set holds, read back through its index after checking both CRCs and every volume header. */
function readPack(dir: string) {
  const b = readFileSync(join(dir, "ampr_zstd.index"));
  const u64 = (o: number) => Number(b.readBigUInt64LE(o));
  const header = Buffer.from(b.subarray(0, 128));
  header.fill(0, 112, 120);
  expect(b.readUInt32LE(112)).toBe(crc32(b.subarray(128)));
  expect(b.readUInt32LE(116)).toBe(crc32(header));
  expect(u64(80) + u64(88)).toBe(b.length);
  const count = b.readUInt32LE(20);
  const id = b.subarray(24, 40);
  const volumes = Array.from({ length: count }, (_, v) => readFileSync(join(dir, `ampr_zstd-00${v}.pak`)));
  volumes.forEach((vol, v) => {
    const h = Buffer.from(vol.subarray(0, 64));
    expect([h.readUInt32LE(16), h.readUInt32LE(20)]).toEqual([v, count]);
    expect(h.subarray(24, 40)).toEqual(id);
    expect(Number(h.readBigUInt64LE(40))).toBe(vol.length - 64);
    expect(u64(u64(72) + v * 8)).toBe(vol.length);
    const crc = h.readUInt32LE(60);
    h.fill(0, 60);
    expect(crc).toBe(crc32(h));
  });
  const out: Record<string, Buffer> = {};
  let total = 0;
  for (let i = 0; i < u64(40); i++) {
    const r = 128 + i * 32;
    const size = u64(r + 8);
    const path = b.subarray(u64(80) + b.readUInt32LE(r + 20), u64(80) + b.readUInt32LE(r + 20) + b.readUInt16LE(r + 24)).toString();
    const parts = [];
    for (let c = b.readUInt32LE(r + 16); parts.length < Math.ceil(size / CHUNK); c++) {
      const e = b.readBigUInt64LE(u64(64) + c * 8);
      const off = Number(e & 0xffffffffn);
      parts.push(volumes[Number((e >> 32n) & 0xfffn)].subarray(off, off + Number((e >> 44n) & 0x3ffffn) + 1));
    }
    out[path] = Buffer.concat(parts);
    total += size;
  }
  expect(u64(96)).toBe(total);
  return out;
}

const packed: [string, Buffer][] = [
  ["data/core.bin", Buffer.alloc(300000, 7)], // two chunks
  ["audio/fr/a.bnk", Buffer.from("french voice")],
  ["audio/en/a.bnk", Buffer.from("english voice")],
  ["audio/de/a.bnk", Buffer.from("german voice")],
  ["lang_fr_text.bin", Buffer.from("french text")],
  ["lang_en_text.bin", Buffer.from("english text")],
];
const loose = ["sce_sys/param.json", "eboot.bin", "movies/fr/intro.mp4", "movies/en/intro.mp4"];

function makeGame(dir: string) {
  write(`${dir}/sce_sys/param.json`, JSON.stringify({ localizedParameters: { defaultLanguage: "en-US", "en-US": {}, "fr-FR": {}, "de-DE": {} } }));
  write(`${dir}/eboot.bin`, "eboot");
  write(`${dir}/movies/fr/intro.mp4`, "french movie");
  write(`${dir}/movies/en/intro.mp4`, "english movie");
  pack(dir, packed);
  write(`${dir}/ampr_emu.index`, emuIndex([...packed.map(([p]) => p), ...loose]));
}

const post = (action: string, params: Record<string, string>) =>
  fetch(`${server.base}/api/${action}?${new URLSearchParams(params)}`, { method: "POST", headers: { "X-Haul": "1" } });

async function run(action: string, path: string, remove?: string) {
  const res = await post(`files/languages/${action}`, remove ? { path: at(path), remove } : { path: at(path) });
  expect(res.status).toBe(202);
  const { id } = await res.json();
  for (let i = 0; i < 200; i++) {
    const task = (await (await fetch(server.base + "/api/tasks")).json()).tasks.find((t: { id: number }) => t.id === id);
    if (task.state !== "queued" && task.state !== "running") return task;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("task never finished");
}

const languages = async (path: string) =>
  (await fetch(`${server.base}/api/files/languages?path=${encodeURIComponent(at(path))}`)).json();

let original: Record<string, Buffer>;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-repack-"));
  mkdirSync(at("user"));
  makeGame(game);
  original = files(at(game));
  server = await startServer(root, { HAUL_LANGUAGE: "de-DE" });
});

afterAll(() => server.stop());

test("removing a language writes the packs and ampr_emu.index again without its files and keeps the old ones aside", async () => {
  const before = await languages(game);
  expect([before.packing, before.console, before.shelf]).toEqual(["zstd", "de-DE", null]);
  expect(await run("remove", game, "fr-FR")).toMatchObject({ kind: "remove languages", state: "done" });

  const kept = Object.fromEntries(packed.filter(([p]) => !/fr/.test(p)));
  expect(readPack(at(game))).toEqual(kept);
  // One volume holds what's left: the second is the old one's name, only in the shelf.
  expect(existsSync(at(`${game}/ampr_zstd-001.pak`))).toBe(false);
  expect(existsSync(at(`${game}/movies/fr/intro.mp4`))).toBe(false);
  expect(Object.keys(readEmu(readFileSync(at(`${game}/ampr_emu.index`)))).sort()).toEqual(
    [...Object.keys(kept), "sce_sys/param.json", "eboot.bin", "movies/en/intro.mp4"].map((p) => `/app0/${p}`).sort(),
  );
  // The shelf holds the old packs, the old index and the loose French file, at their paths.
  const aside = files(at(shelf));
  expect(Object.keys(aside).sort()).toEqual(
    [".haul-languages", "ampr_emu.index", "ampr_zstd-000.pak", "ampr_zstd-001.pak", "ampr_zstd.index", "movies/fr/intro.mp4"].sort(),
  );
  expect(aside[".haul-languages"].toString()).toBe("fr-FR");
  expect(aside["ampr_zstd-001.pak"]).toEqual(original["ampr_zstd-001.pak"]);
  const after = await languages(game);
  expect(after.shelf).toEqual({ languages: ["fr-FR"], size: Object.values(aside).reduce((n, b) => n + b.length, 0) });
  expect(after.languages.find((l: { tag: string }) => l.tag === "fr-FR").size).toBe(0);
});

test("a game with removed languages can't be trimmed again, moved, renamed or deleted until Confirm or Put back", async () => {
  expect((await post("files/languages/remove", { path: at(game), remove: "ja-JP" })).status).toBe(409);
  expect((await post("files/rename", { path: at(game), name: "Other" })).status).toBe(409);
  expect((await post("files/delete", { path: at(game) })).status).toBe(409);
  mkdirSync(at("data/Moved"));
  expect((await post("files/move", { path: at(game), dest: at("data/Moved") })).status).toBe(409);
});

test("Put back puts every file back as it was and drops the shelf", async () => {
  expect(await run("restore", game)).toMatchObject({ kind: "put back languages", state: "done" });
  expect(files(at(game))).toEqual(original);
  expect(existsSync(at(shelf))).toBe(false);
  expect((await languages(game)).shelf).toBeNull();
  expect((await post("files/languages/restore", { path: at(game) })).status).toBe(404);
});

test("Confirm deletes the shelf and keeps the trimmed game", async () => {
  await run("remove", game, "fr-FR");
  const trimmed = files(at(game));
  const res = await post("files/languages/confirm", { path: at(game) });
  expect(res.status).toBe(202);
  for (let i = 0; i < 100 && existsSync(at(shelf)); i++) await new Promise((r) => setTimeout(r, 25));
  expect(existsSync(at(shelf))).toBe(false);
  expect(files(at(game))).toEqual(trimmed);
  expect(readPack(at(game))["audio/en/a.bnk"]).toEqual(Buffer.from("english voice"));
});

test("the default language, the console's language and unknown tags stay", async () => {
  makeGame("data/Keep Game");
  for (const remove of ["en-US", "de-DE", "fr-FR,en-US", "xx-XX", ""]) {
    expect((await post("files/languages/remove", { path: at("data/Keep Game"), remove })).status).toBe(400);
  }
  // The index has to pass its checks before anything is written.
  const index = readFileSync(at("data/Keep Game/ampr_zstd.index"));
  index[200] ^= 1;
  writeFileSync(at("data/Keep Game/ampr_zstd.index"), index);
  expect((await post("files/languages/remove", { path: at("data/Keep Game"), remove: "fr-FR" })).status).toBe(400);
  expect(existsSync(at("data/.Keep Game.languages"))).toBe(false);
});

test("a start after a stop mid-swap puts the game back", async () => {
  makeGame("data/Crash Game");
  const before = files(at("data/Crash Game"));
  // Stopped with the old index and one volume already in the shelf, and a half written temp beside it.
  mkdirSync(at("data/.Crash Game.languages"));
  renameSync(at("data/Crash Game/ampr_zstd.index"), at("data/.Crash Game.languages/ampr_zstd.index"));
  renameSync(at("data/Crash Game/ampr_zstd-000.pak"), at("data/.Crash Game.languages/ampr_zstd-000.pak"));
  write("data/Crash Game/ampr_zstd-000.pak", "new volume");
  write("data/haul/languages", at("data/Crash Game"));
  const restarted = await startServer(root);
  await restarted.stop();
  expect(files(at("data/Crash Game"))).toEqual(before);
  expect(existsSync(at("data/.Crash Game.languages"))).toBe(false);
  expect(existsSync(at("data/haul/languages"))).toBe(false);
});

/** A plain dump folder: loose files only. */
function makePlain(dir: string) {
  write(`${dir}/sce_sys/param.json`, JSON.stringify({ localizedParameters: { defaultLanguage: "en-US", "en-US": {}, "fr-FR": {}, "de-DE": {} } }));
  write(`${dir}/eboot.bin`, "eboot");
  write(`${dir}/audio/fr/a.bnk`, "french voice");
  write(`${dir}/audio/en/a.bnk`, "english voice");
  write(`${dir}/lang_fr_text.bin`, "french text");
  write(`${dir}/lang_en_text.bin`, "english text");
}

test("a plain folder's language files move into the shelf, with no temp and no space needed, and back", async () => {
  const plain = "data/Plain Game";
  makePlain(plain);
  const before = files(at(plain));
  expect((await languages(plain)).packing).toBe("plain");
  expect(await run("remove", plain, "fr-FR")).toMatchObject({ kind: "remove languages", state: "done", total: 0 });
  expect(Object.keys(files(at(plain))).sort()).toEqual(["audio/en/a.bnk", "eboot.bin", "lang_en_text.bin", "sce_sys/param.json"]);
  expect(Object.keys(files(at("data/.Plain Game.languages"))).sort()).toEqual([".haul-languages", "audio/fr/a.bnk", "lang_fr_text.bin"]);
  expect(readdirSync(at("data")).filter((n) => n.startsWith(".haul-"))).toEqual([]);
  expect((await post("files/delete", { path: at(plain) })).status).toBe(409);
  expect(await run("restore", plain)).toMatchObject({ state: "done" });
  expect(files(at(plain))).toEqual(before);
  expect(existsSync(at("data/.Plain Game.languages"))).toBe(false);
});

test("a plain folder holding ampr_ files, an LZ4 game and games under user/ can't be trimmed", async () => {
  makePlain("data/Emu Game");
  write("data/Emu Game/ampr_emu.index", "index");
  makePlain("data/Lz4 Game");
  write("data/Lz4 Game/ampr_assets.index", "");
  for (const dir of ["data/Emu Game", "data/Lz4 Game"]) {
    expect((await post("files/languages/remove", { path: at(dir), remove: "fr-FR" })).status).toBe(400);
  }
  // Installs live under user/, which Haul never changes.
  for (const dir of ["user/app/PPSA01111", "mnt/usb0/user/app/PPSA02222"]) {
    makePlain(dir);
    expect((await post("files/languages/remove", { path: at(dir), remove: "fr-FR" })).status).toBe(403);
    expect(existsSync(at(`${dir}/audio/fr/a.bnk`))).toBe(true);
  }
});

test("a shelf whose game folder is gone is a leftover, and Confirm deletes it", async () => {
  makePlain("data/Gone Game");
  await run("remove", "data/Gone Game", "fr-FR");
  rmSync(at("data/Gone Game"), { recursive: true });
  // Not Haul's: no manifest.
  write("data/.Other.languages/a.bin", "x");
  const leftovers = async () => (await (await fetch(server.base + "/api/leftovers")).json()).leftovers;
  expect(await leftovers()).toEqual([{ titleId: "", name: "Gone Game", drive: "internal", kind: "languages", size: expect.any(Number), path: at("data/Gone Game") }]);
  expect((await post("files/languages/confirm", { path: at("data/Gone Game") })).status).toBe(202);
  for (let i = 0; i < 100 && existsSync(at("data/.Gone Game.languages")); i++) await new Promise((r) => setTimeout(r, 25));
  expect(await leftovers()).toEqual([]);
});
