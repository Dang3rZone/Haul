import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;
let root: string;
const game = "mnt/usb0/homebrew/Lang Game";

function file(path: string, content: string | Buffer) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** ampr_zstd.index (AMPRZPK1 version 1) for packed files given as path, logical size and each chunk's stored size. */
function zstdIndex(files: [string, number, number[]][]) {
  const records = Buffer.alloc(32 * files.length);
  const chunks: Buffer[] = [];
  let first = 0;
  let at = 0;
  files.forEach(([path, size, stored], i) => {
    records.writeBigUInt64LE(BigInt(size), i * 32 + 8);
    records.writeUInt32LE(first, i * 32 + 16);
    records.writeUInt32LE(at, i * 32 + 20);
    records.writeUInt16LE(Buffer.byteLength(path), i * 32 + 24);
    for (const bytes of stored) chunks.push(Buffer.from(new BigUint64Array([(BigInt(bytes - 1) << 44n) | 64n]).buffer));
    first += stored.length;
    at += Buffer.byteLength(path);
  });
  const strings = Buffer.from(files.map(([path]) => path).join(""));
  const header = Buffer.alloc(128);
  header.write("AMPRZPK1");
  header.writeUInt32LE(1, 8);
  header.writeUInt32LE(128, 12);
  header[16] = 18;
  const chunksOff = 128 + records.length;
  const stringsOff = chunksOff + 8 * first;
  [files.length, first, 128, chunksOff, stringsOff, stringsOff].forEach((v, i) => header.writeBigUInt64LE(BigInt(v), 40 + 8 * i));
  header.writeBigUInt64LE(BigInt(strings.length), 88);
  return Buffer.concat([header, records, ...chunks, strings]);
}

/** ampr_assets.index (AMPRPAK4 version 4) with one pack, for files given as path, packed or not and each chunk's
 * stored size. */
function lz4Index(files: [string, boolean, number[]][]) {
  const names = [...files.map(([path]) => path), "ampr_assets-000.pak"];
  const records = Buffer.alloc(48 * files.length);
  const pack = Buffer.alloc(32);
  const chunks: Buffer[] = [];
  let first = 0;
  let at = 0;
  names.forEach((name, i) => {
    const len = Buffer.byteLength(name);
    const record = i < files.length ? records.subarray(i * 48) : pack.subarray(16);
    if (i < files.length) {
      const [, packed, stored] = files[i];
      records.writeUInt32LE(first, i * 48 + 24);
      records.writeUInt32LE(stored.length, i * 48 + 28);
      records.writeUInt32LE(packed ? 1 : 0, i * 48 + 40);
      for (const bytes of stored) {
        const chunk = Buffer.alloc(12);
        chunk.writeUInt32LE((1 << 20) | (bytes - 1), 8);
        chunks.push(chunk);
      }
      first += stored.length;
    }
    record.writeUInt32LE(at, i < files.length ? 32 : 0);
    record.writeUInt32LE(len, i < files.length ? 36 : 4);
    at += len + 1;
  });
  const strings = Buffer.from(names.map((name) => `${name}\0`).join(""));
  const header = Buffer.alloc(128);
  header.write("AMPRPAK4");
  [4, 128, 0, 0x01020304].forEach((v, i) => header.writeUInt32LE(v, 8 + 4 * i));
  header.writeBigUInt64LE(BigInt(files.length), 40);
  header.writeBigUInt64LE(BigInt(first), 48);
  header.writeUInt32LE(1, 56);
  [48, 12, 32].forEach((v, i) => header.writeUInt32LE(v, 60 + 4 * i));
  const chunksOff = 128 + records.length;
  const packsOff = chunksOff + 12 * first;
  [128, chunksOff, packsOff, packsOff + 32, strings.length].forEach((v, i) => header.writeBigUInt64LE(BigInt(v), 72 + 8 * i));
  return Buffer.concat([header, records, ...chunks, pack, strings]);
}

const declare = (path: string) =>
  file(`${path}/sce_sys/param.json`, JSON.stringify({ localizedParameters: { defaultLanguage: "en-US", "en-US": {}, "fr-FR": {}, "de-DE": {} } }));

const languages = async (path: string) => {
  const res = await fetch(`${server.base}/api/files/languages?path=${encodeURIComponent(join(root, path))}`);
  return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-lang-"));
  mkdirSync(join(root, "user"));
  // A tag the table doesn't know is left out, and braces inside titles don't end the object early.
  const declared = ["en-US", "fr-FR", "de-DE", "ja-JP", "es-ES", "es-419", "xx-XX"];
  const params = Object.fromEntries(declared.map((tag) => [tag, { titleName: "Lang Game }" }]));
  file(`${game}/sce_sys/param.json`, JSON.stringify({ titleId: "PPSA05555", localizedParameters: { defaultLanguage: "en-US", ...params } }));
  const sizes: Record<string, number> = {
    "audio/en/voice.bnk": 1000, // a two letter code as a whole folder name
    "audio/fr/voice.bnk": 100,
    "text/French_subs.txt": 10, // an English name as a word of its own
    "audio/DE_de/a.bnk": 20, // a tag with _, in any case
    "audio/de-DE/b.bnk": 200,
    "audio/voice_ja-JP.bnk": 300,
    "audio/es-419/c.bnk": 50, // the tag tells the two Spanish apart
    "audio/Español/d.bnk": 40, // their own name doesn't: it names both, so it counts for none
    "audio/French_German.bnk": 7, // two languages count for none
    "movies/fr.mp4": 5, // a two letter code counts only as a folder
    "Frenchy/e.bin": 3, // not a word of its own
    "audio/pt/f.bnk": 17, // a language the game doesn't declare
    "sce_sys/fr/g.dat": 9, // never sce_sys, executables or packs
    "French.prx": 11,
    "ampr_French.bin": 13,
  };
  for (const [path, size] of Object.entries(sizes)) file(`${game}/${path}`, Buffer.alloc(size));
  // Packed files count with what they take inside the packs, added to the loose ones.
  declare("data/Zstd Game");
  file("data/Zstd Game/audio/fr/loose.bnk", Buffer.alloc(20));
  file("data/Zstd Game/ampr_zstd-000.pak", "");
  file("data/Zstd Game/ampr_zstd.index", zstdIndex([["audio/fr/a.bnk", 300000, [1000, 500]], ["audio/de-DE/b.bnk", 10, [7]], ["French_German.bnk", 4, [3]], ["sce_sys/fr/c.dat", 5, [5]], ["lang_ko_voice.archive", 4, [40]], ["lang_ru_voice.archive", 4, [50]]]));
  // Cyberpunk's names: voices for 11 codes (two of them again under addcont0), texts for 19, codes that aren't
  // PS5 tags, languages the game doesn't declare, and short words with no other code beside them.
  file("data/Cyber/sce_sys/param.json", JSON.stringify({ localizedParameters: Object.fromEntries(["en-US", "de-DE", "es-ES", "fr-FR", "it-IT", "ja-JP", "pl-PL", "pt-BR"].map((t) => [t, {}])) }));
  const voices = ["de", "en", "es-es", "fr", "it", "ja", "ko", "pl", "pt", "ru", "zh-cn"];
  for (const code of voices) file(`data/Cyber/base/localization/lang_${code}_voice.archive`, Buffer.alloc(1000));
  for (const code of ["en", "fr"]) file(`data/Cyber/addcont0/base/localization/lang_${code}_voice.archive`, Buffer.alloc(500));
  for (const code of [...voices, "ar", "cs", "es-mx", "hu", "th", "tr", "ua", "zh-tw"]) file(`data/Cyber/base/localization/lang_${code}_text.archive`, Buffer.alloc(10));
  for (const path of ["ui/it_menu.png", "ui/de_icon.png", "fx/fx_no_fade.bin"]) file(`data/Cyber/${path}`, Buffer.alloc(7));
  declare("data/Bad Index");
  file("data/Bad Index/ampr_zstd.index", zstdIndex([["audio/fr/a.bnk", 300000, [1000]]]));
  declare("data/Lz4 Game");
  file("data/Lz4 Game/audio/fr/loose.bnk", Buffer.alloc(20));
  file("data/Lz4 Game/ampr_assets-000.pak", "");
  file("data/Lz4 Game/ampr_assets.index", lz4Index([["/app0/audio/fr/a.bnk", true, [1000, 500]], ["/APP0/audio/de-DE/b.bnk", true, [7]], ["/app0/audio/fr/loose.bnk", false, []]]));
  declare("data/Bad Lz4");
  file("data/Bad Lz4/ampr_assets.index", lz4Index([["/data/audio/fr/a.bnk", true, [1000]]]));
  server = await startServer(root);
});

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

test("lists the declared languages with the bytes of the files that name each one alone", async () => {
  expect(await languages(game)).toEqual({
    status: 200,
    body: {
      languages: [
        { tag: "de-DE", name: "German", declared: true, size: 220, default: false },
        { tag: "en-US", name: "English", declared: true, size: 1000, default: true },
        { tag: "es-419", name: "Spanish", declared: true, size: 50, default: false },
        { tag: "es-ES", name: "Spanish", declared: true, size: 0, default: false },
        { tag: "fr-FR", name: "French", declared: true, size: 110, default: false },
        { tag: "ja-JP", name: "Japanese", declared: true, size: 300, default: false },
      ],
      packing: "plain",
      console: null,
      shelf: null,
    },
  });
});

test("a folder that declares no languages has none, and only game drives are walked", async () => {
  expect(await languages("mnt/usb0/homebrew")).toEqual({ status: 200, body: { languages: [], packing: "plain", console: null, shelf: null } });
  expect((await languages("mnt")).status).toBe(403);
  expect((await languages(`${game}/French.prx`)).status).toBe(400);
});

const sizes = async (path: string) =>
  (await languages(path)).body.languages.map((l: { tag: string; size: number | null; declared: boolean }) => `${l.tag} ${l.size}${l.declared ? "" : " undeclared"}`);

test("a zstd game adds its packed files from ampr_zstd.index, at their stored sizes", async () => {
  expect(await sizes("data/Zstd Game")).toEqual(["de-DE 7", "en-US 0", "fr-FR 1520", "ko-KR 40 undeclared", "ru-RU 50 undeclared"]);
  // A file whose chunks run past the chunk table is a bad index: nothing listed rather than a partial count.
  expect(await sizes("data/Bad Index")).toEqual(["de-DE null", "en-US null", "fr-FR null"]);
});

test("a code in a file name counts when the same name holds another code, declared or not", async () => {
  expect(await sizes("data/Cyber")).toEqual([
    "ar-AE 10 undeclared",
    "cs-CZ 10 undeclared",
    "de-DE 1010",
    "en-US 1510",
    "es-419 10 undeclared",
    "es-ES 1010",
    "fr-FR 1510",
    "hu-HU 10 undeclared",
    "it-IT 1010",
    "ja-JP 1010",
    "ko-KR 1010 undeclared",
    "pl-PL 1010",
    "pt-BR 1010",
    "ru-RU 1010 undeclared",
    "th-TH 10 undeclared",
    "tr-TR 10 undeclared",
    "uk-UA 10 undeclared",
    "zh-Hans 1010 undeclared",
    "zh-Hant 10 undeclared",
  ]);
});

test("an LZ4 game adds its packed files from ampr_assets.index, at their stored sizes", async () => {
  // Its unpacked records are the loose files, counted once.
  expect(await sizes("data/Lz4 Game")).toEqual(["de-DE 7", "en-US 0", "fr-FR 1520"]);
  expect((await languages("data/Lz4 Game")).body.packing).toBe("lz4");
  expect(await sizes("data/Bad Lz4")).toEqual(["de-DE null", "en-US null", "fr-FR null"]);
});

test("sizes are unknown when something below couldn't be read", async () => {
  // A tree deeper than PATH_MAX, built and taken apart by renames so no single call needs the long path.
  const name = "d".repeat(250);
  mkdirSync(join(root, "deep0", name), { recursive: true });
  for (let i = 1; i < 18; i++) {
    mkdirSync(join(root, `deep${i}`));
    renameSync(join(root, `deep${i - 1}`), join(root, `deep${i}`, name));
  }
  renameSync(join(root, "deep17"), join(root, game, "deep"));
  try {
    expect((await languages(game)).body.languages.map((l: { size: number | null }) => l.size)).toEqual(Array(6).fill(null));
  } finally {
    let top = join(root, game, "deep");
    for (let i = 0; i < 18; i++) {
      renameSync(join(top, name), join(root, `up${i}`));
      rmSync(top, { recursive: true });
      top = join(root, `up${i}`);
    }
    rmSync(top, { recursive: true });
  }
});
