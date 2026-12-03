import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

// The PS5 browser is an older WebKit (the build targets Safari 13), so the styles must not use
// CSS that it ignores. Ignored CSS breaks layout silently, so it is checked here.
const dir = "web/src";
const sheets = readdirSync(dir)
  .filter((f) => f.endsWith(".css"))
  .map((f) => ({ file: f, css: readFileSync(join(dir, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "") }));

test.each([
  ["inset", /(^|[;{\s])inset\s*:/m],
  ["aspect-ratio", /aspect-ratio/],
  ["clamp()", /clamp\(/],
  [":focus-visible", /:focus-visible/],
  [":is() / :where() / :has()", /:(is|where|has)\(/],
  ["calc() inside a colour", /(hsl|rgb)a?\([^)]*calc\(/],
  ["gradient-clipped text (the HAUL wordmark rendered nearly invisible)", /background-clip:\s*text/],
])("styles avoid %s", (_name, pattern) => {
  for (const { file, css } of sheets) expect(css, file).not.toMatch(pattern);
});

test("flex layouts don't rely on gap", () => {
  for (const { file, css } of sheets) {
    for (const block of css.split("}")) {
      if (/display:\s*(inline-)?flex/.test(block)) expect(block, `${file}: ${block.trim()}`).not.toMatch(/(^|[;{\s])gap\s*:/m);
    }
  }
});
