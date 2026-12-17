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

// On the PS5 and phones a tall dialog ran off the screen with its buttons, since the backdrop doesn't scroll, and
// the columns' scroll bars were drawn over it.
test("dialogs scroll within the screen, Remove languages' list scrolls on its own, and nothing behind a dialog scrolls", () => {
  document.head.innerHTML = `<style>${readFileSync(join(dir, "styles.css"), "utf8")}</style>`;
  document.documentElement.classList.add("dialog-open");
  document.body.innerHTML = `<aside class="sidebar"></aside><div class="columns"><div class="entries"></div></div>
    <div class="backdrop"><div class="modal"><div class="langs"><label><input type="checkbox" checked></label></div></div></div>`;
  const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
  // jsdom turns vh into px (its window is 768 px high).
  expect([style(".modal").maxHeight, style(".modal").overflowY]).toEqual([`${(innerHeight * 78) / 100}px`, "auto"]);
  expect([style(".langs").maxHeight, style(".langs").overflowY]).toEqual([`${(innerHeight * 30) / 100}px`, "auto"]);
  expect([".sidebar", ".columns", ".entries"].map((s) => style(s).overflowY)).toEqual(["hidden", "hidden", "hidden"]);
  document.documentElement.classList.remove("dialog-open");
  expect(style(".entries").overflowY).toBe("auto");
  expect(style(".langs input").backgroundImage).toMatch(/^url\("data:image\/svg\+xml/);
  // .modal input's 44 px text box height stretched each box over the next row.
  expect([style(".langs input").minHeight, style(".langs input").height, style(".langs input").paddingTop]).toEqual(["0px", "24px", "0px"]);
});

// A package's game name line came before its size in the row, so the size dropped to a third line.
test("a Files row keeps its size beside the name when a game name line follows", () => {
  document.head.innerHTML = `<style>${readFileSync(join(dir, "styles.css"), "utf8")}</style>`;
  document.body.innerHTML = `<button class="row"><svg></svg><span class="entry-name">a.pkg</span><span class="entry-title">Game</span><span class="entry-size">1 GB</span></button>`;
  const size = getComputedStyle(document.querySelector(".entry-size")!);
  expect([size.gridRowStart, size.gridColumnStart]).toEqual(["1", "3"]);
});

// The list view's fixed columns made a 390 px phone scroll sideways. jsdom skips @media and has no layout,
// so this applies the phone rules itself and adds up a row's fixed widths.
// Room for the name in a Games list row at a window width: the row's fixed columns and gaps, less the page's
// padding (32 px a side), the row's (12 px plus a 1 px border a side) and the sidebar above 900 px.
const css = readFileSync(join(dir, "styles.css"), "utf8");
const phone = css.match(/@media \(max-width: 600px\) \{([\s\S]*?)\n\}/)![1];
function listRow(width: number) {
  document.head.innerHTML = `<style>${css}${width <= 600 ? phone : ""}</style>`;
  document.body.innerHTML = `<ul class="games list"><li class="game"><div class="info"><div class="title-line"><span class="name"></span><span class="playing"></span></div><div class="details"><span class="place"></span><span class="title-id"></span><dl class="meta"><dt></dt><dd class="version"></dd><dd class="size"></dd><dd class="played"></dd><dd class="time"></dd><dd class="also"></dd></dl></div></div></li></ul>`;
  const { gridTemplateColumns, gridColumnGap } = getComputedStyle(document.querySelector(".game")!);
  const columns = gridTemplateColumns.match(/minmax\([^)]*\)|\S+/g)!;
  const fixed = columns.reduce((sum, column) => sum + parseFloat(column.replace("minmax(", "")), 0) + (columns.length - 1) * parseFloat(gridColumnGap);
  return width - 64 - 26 - (width > 900 ? 280 : 0) - fixed;
}
const shown = (selector: string) => getComputedStyle(document.querySelector(selector)!).display;

test("a Games list row gives the name its own line with at least 180 px at any width (#188)", () => {
  for (const width of [390, 600, 601, 667, 740, 900, 901, 1000, 1020, 1200, 1920]) expect(listRow(width), `${width} px`).toBeGreaterThanOrEqual(180);
  // The name and Playing share one line, and every detail sits inline in one line under it, whatever is shown.
  expect([shown(".info"), shown(".title-line"), shown(".details"), shown(".meta"), shown(".place")]).toEqual(["block", "flex", "block", "inline", "inline"]);
  for (const dd of ["version", "size", "played", "time"]) expect(shown(`.${dd}`), dd).toBe("inline");
  expect([shown("dt"), shown(".also")]).toEqual(["none", "block"]);
  // Copies elsewhere say what they are, since the labels are hidden.
  expect(getComputedStyle(document.querySelector(".also")!, "::before").content).toBe('"Also on "');
});

test("a game card lays out every part on its own: the list row's wrappers are no boxes there", () => {
  document.head.innerHTML = `<style>${css}</style>`;
  document.body.innerHTML = `<ul class="games grid"><li class="game"><div class="info"><div class="title-line"></div><div class="details"></div></div></li></ul>`;
  expect([shown(".title-line"), shown(".details")]).toEqual(["contents", "contents"]);
});

test("Quit Haul is quieter than Report a bug: small borderless text, red when pointed at or focused, still a 44 px target", () => {
  document.head.innerHTML = `<style>${readFileSync(join(dir, "styles.css"), "utf8")}</style>`;
  document.body.innerHTML = `<aside class="sidebar"><button class="report-bug"></button><button class="quit"></button></aside>`;
  const quit = getComputedStyle(document.querySelector(".quit")!);
  expect([quit.fontSize, quit.borderStyle, quit.minHeight, quit.alignSelf]).toEqual(["13px", "none", "44px", "flex-start"]);
  const rules = Array.from(document.styleSheets[0].cssRules) as CSSStyleRule[];
  const red = rules.filter((r) => /var\(--danger\)/.test(r.style?.color ?? "")).map((r) => r.selectorText).join(",");
  expect(red).toContain(".quit:hover");
  expect(red).toContain(".quit:focus");
});

test("Install is steel beside copper Haul: pointing at the card leaves it alone, pointing at or focusing it lights four corners (#250)", () => {
  document.head.innerHTML = `<style>${readFileSync(join(dir, "styles.css"), "utf8")}</style>`;
  const rules = Array.from(document.styleSheets[0].cssRules) as CSSStyleRule[];
  const steel = rules.filter((r) => r.style?.color === "var(--steel)").map((r) => r.selectorText).join(",");
  expect(steel).toContain(".game:hover .haul.install");
  const lit = rules.find((r) => r.selectorText?.includes(".haul.install:hover"))!;
  expect(lit.selectorText).toContain(".haul.install:focus");
  expect(lit.style.color).toBe("var(--copper-hi)");
  expect(lit.style.backgroundImage.match(/linear-gradient/g)).toHaveLength(8);
  expect(lit.style.backgroundPosition.split(",")).toHaveLength(8);
});
