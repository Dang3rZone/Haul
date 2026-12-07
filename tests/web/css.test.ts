// @vitest-environment jsdom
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

// jsdom applies the stylesheet's cascade (not layout), so it catches a later rule overriding an earlier one.
test("sidebar folders and kind chips are 44 px targets, and badges keep their case (exFAT)", () => {
  document.head.innerHTML = `<style>${readFileSync(join(dir, "styles.css"), "utf8")}</style>`;
  document.body.innerHTML = `<div class="folders"><button></button></div><div class="kinds"><button></button></div><span class="kind"></span>`;
  document.querySelectorAll("button").forEach((button) => expect(getComputedStyle(button).minHeight).toBe("44px"));
  expect(getComputedStyle(document.querySelector(".kind")!).textTransform).not.toBe("uppercase");
});

// The PS5 browser shrinks flex items below their content: the drive folders ended up under Report a bug.
test("sidebar sections keep their height and a gap above Report a bug, so a long sidebar scrolls", () => {
  document.head.innerHTML = `<style>${readFileSync(join(dir, "styles.css"), "utf8")}</style>`;
  document.body.innerHTML = `<aside class="sidebar"><div class="folders"></div></aside>`;
  expect(getComputedStyle(document.querySelector(".folders")!).flexShrink).toBe("0");
  // Report a bug's auto top margin is 0 when the sidebar is full, so the folders above it keep their own gap.
  expect(getComputedStyle(document.querySelector(".folders")!).marginBottom).toBe("26px");
});

// A package's game name line came before its size in the row, so the size dropped to a third line.
test("a Files row keeps its size beside the name when a game name line follows", () => {
  document.head.innerHTML = `<style>${readFileSync(join(dir, "styles.css"), "utf8")}</style>`;
  document.body.innerHTML = `<button class="row"><svg></svg><span class="entry-name">a.pkg</span><span class="entry-title">Game</span><span class="entry-size">1 GB</span></button>`;
  const size = getComputedStyle(document.querySelector(".entry-size")!);
  expect([size.gridRowStart, size.gridColumnStart]).toEqual(["1", "3"]);
});
