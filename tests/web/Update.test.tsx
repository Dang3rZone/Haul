// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { App } from "../../web/src/App";
import { reply, stubFetch } from "./stub";

const RELEASES = "https://api.github.com/repos/Dang3rZone/Haul/releases/latest";

function serve(version: string, release: unknown) {
  const asked: string[] = [];
  stubFetch((url) => {
    asked.push(url);
    if (url === "/api/drives") return reply({ drives: [] });
    if (url === "/api/games") return reply({ games: [] });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url === "/api/version") return reply({ name: "Haul", version });
    if (url === RELEASES) return release;
  });
  render(<App />);
  return asked;
}

afterEach(() => {
  cleanup();
});

test("a newer release shows a link to it", async () => {
  serve("0.9.0", { tag_name: "v0.10.0", html_url: "https://github.com/Dang3rZone/Haul/releases/tag/v0.10.0" });
  const link = await screen.findByRole("link", { name: "Haul 0.10.0 is out" });
  expect(link.getAttribute("href")).toBe("https://github.com/Dang3rZone/Haul/releases/tag/v0.10.0");
});

test.each([
  ["the same release", "0.3.0", { tag_name: "v0.3.0", html_url: "x" }],
  ["an older release", "0.10.0", { tag_name: "v0.9.0", html_url: "x" }],
  ["a failed request", "0.3.0", undefined],
])("%s shows nothing", async (_, version, release) => {
  const asked = serve(version, release);
  await screen.findByRole("button", { name: "Report a bug" });
  await new Promise((r) => setTimeout(r, 20));
  expect(asked).toContain(RELEASES);
  // The notice itself: release notes in the What's new dialog can say "is out" too.
  expect(document.querySelector(".update")).toBeNull();
});

test("a dev build doesn't ask", async () => {
  const asked = serve("0.0.0-abc1234", { tag_name: "v9.0.0", html_url: "x" });
  await screen.findByRole("button", { name: "Report a bug" });
  await new Promise((r) => setTimeout(r, 20));
  expect(asked).toContain("/api/version");
  expect(asked).not.toContain(RELEASES);
});

test("on the PS5 the notice points to the payload manager instead of a release page it can't use", async () => {
  const ua = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
  Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (PlayStation; PlayStation 5/13.00) AppleWebKit/605.1.15", configurable: true });
  try {
    serve("0.9.0", { tag_name: "v0.10.0", html_url: "https://github.com/Dang3rZone/Haul/releases/tag/v0.10.0" });
    await screen.findByText("Haul 0.10.0 is out. Update it from your payload manager.");
    expect(screen.queryByRole("link", { name: /is out/ })).toBeNull();
  } finally {
    if (ua) Object.defineProperty(window.navigator, "userAgent", ua);
    else delete (window.navigator as { userAgent?: string }).userAgent;
  }
});
