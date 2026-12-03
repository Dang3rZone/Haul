// Turns the built UI (build/web) into build/assets.c so the server can serve it from memory.
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { extname, join, relative } from "node:path";

const [input, output] = process.argv.slice(2);
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

const files = (dir) =>
  readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]));

const entries = files(input).sort();
let c = '#include "assets.h"\n\n';
entries.forEach((file, i) => {
  const bytes = [...readFileSync(file)].join(",");
  c += `static const unsigned char asset_${i}[] = {${bytes}};\n`;
});
c += "\nconst asset_t assets[] = {\n";
entries.forEach((file, i) => {
  const url = "/" + relative(input, file).split("\\").join("/");
  const type = TYPES[extname(file)] ?? "application/octet-stream";
  c += `  {"${url}", "${type}", asset_${i}, sizeof(asset_${i})},\n`;
});
c += `};\n\nconst size_t assets_count = ${entries.length};\n`;
writeFileSync(output, c);
