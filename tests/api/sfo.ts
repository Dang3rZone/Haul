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
