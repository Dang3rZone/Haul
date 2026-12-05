/** Builds a PS4 param.sfo with UTF-8 string entries, laid out like the console's own. */
export function sfo(fields: Record<string, string>): Buffer {
  const entries = Object.entries(fields);
  const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
  const keys = pad(Buffer.concat(entries.map(([key]) => Buffer.from(key + "\0"))));
  const values = entries.map(([, value]) => Buffer.from(value + "\0", "utf8"));
  const keyStart = 20 + 16 * entries.length;
  const dataStart = keyStart + keys.length;
  const header = Buffer.alloc(20);
  header.write("\0PSF", 0, "latin1");
  header.writeUInt32LE(0x101, 4);
  header.writeUInt32LE(keyStart, 8);
  header.writeUInt32LE(dataStart, 12);
  header.writeUInt32LE(entries.length, 16);
  let keyOffset = 0;
  let dataOffset = 0;
  const index = entries.map(([key], i) => {
    const entry = Buffer.alloc(16);
    const max = pad(values[i]).length;
    entry.writeUInt16LE(keyOffset, 0);
    entry.writeUInt16LE(0x0204, 2);
    entry.writeUInt32LE(values[i].length, 4);
    entry.writeUInt32LE(max, 8);
    entry.writeUInt32LE(dataOffset, 12);
    keyOffset += key.length + 1;
    dataOffset += max;
    return entry;
  });
  return Buffer.concat([header, ...index, keys, ...values.map(pad)]);
}

/** Builds the start of a PS4 package: a big-endian header, a table of 32 byte entries, then the data.
 * An encrypted param.sfo entry comes first, so readers must skip it and use the plain one. */
export function pkg(paramSfo: Buffer): Buffer {
  const tableOffset = 0x100;
  const entries = [
    { id: 0x0001, flags: 0, data: Buffer.from("head") },
    { id: 0x1000, flags: 0x80000000, data: Buffer.alloc(32, 0xee) },
    { id: 0x1000, flags: 0, data: paramSfo },
  ];
  let offset = tableOffset + entries.length * 32;
  const table = entries.map(({ id, flags, data }) => {
    const entry = Buffer.alloc(32);
    entry.writeUInt32BE(id, 0x00);
    entry.writeUInt32BE(flags, 0x08);
    entry.writeUInt32BE(offset, 0x10);
    entry.writeUInt32BE(data.length, 0x14);
    offset += data.length;
    return entry;
  });
  const header = Buffer.alloc(tableOffset);
  header.writeUInt32BE(0x7f434e54, 0x00);
  header.writeUInt32BE(entries.length, 0x10);
  header.writeUInt32BE(tableOffset, 0x18);
  return Buffer.concat([header, ...table, ...entries.map((e) => e.data)]);
}

/** Builds the start of a game package: the \x7fCNT header with its content ID and type, behind a PS5
 * \x7fFIH header when `ps5` is set. A PS5 package can carry param.json as entry 0x2000, with offsets
 * counted from the CNT header and an encrypted copy first that readers must skip. */
export function fpkg(contentId: string, type: number, ps5 = false, paramJson?: string): Buffer {
  let cnt = Buffer.alloc(0x100);
  cnt.writeUInt32BE(0x7f434e54, 0x00);
  cnt.write(contentId, 0x40, "latin1");
  cnt.writeUInt32BE(type, 0x74);
  if (!ps5) return cnt;
  if (paramJson) {
    const json = Buffer.from(paramJson);
    const entries = [
      { flags: 0x80000000, data: Buffer.alloc(16, 0xee) },
      { flags: 0, data: json },
    ];
    let offset = 0x100 + 32 * entries.length;
    const table = entries.map(({ flags, data }) => {
      const entry = Buffer.alloc(32);
      entry.writeUInt32BE(0x2000, 0x00);
      entry.writeUInt32BE(flags, 0x08);
      entry.writeUInt32BE(offset, 0x10);
      entry.writeUInt32BE(data.length, 0x14);
      offset += data.length;
      return entry;
    });
    cnt.writeUInt32BE(entries.length, 0x10);
    cnt.writeUInt32BE(0x100, 0x18);
    cnt = Buffer.concat([cnt, ...table, ...entries.map((e) => e.data)]);
  }
  const fih = Buffer.alloc(0x1000);
  fih.writeUInt32BE(0x7f464948, 0x00);
  fih.writeBigUInt64LE(BigInt(fih.length), 0x58);
  return Buffer.concat([fih, cnt]);
}
