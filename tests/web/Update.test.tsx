// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import { UpdateNotice } from "../../web/src/Update";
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
  vi.useRealTimers();
});

test("a newer release shows a link to it in place of What's new", async () => {
  serve("0.9.0", { tag_name: "v0.10.0", html_url: "https://github.com/Dang3rZone/Haul/releases/tag/v0.10.0" });
  const link = await screen.findByRole("link", { name: "Haul 0.10.0 is out" });
  expect(link.getAttribute("href")).toBe("https://github.com/Dang3rZone/Haul/releases/tag/v0.10.0");
  expect(screen.queryByRole("button", { name: "What's new" })).toBeNull();
  expect(document.querySelector(".version")!.textContent).toBe("v0.9.0");
});

test("the sidebar always says which version runs, a test build included", async () => {
  serve("0.0.0-3a74c2d", undefined);
  await screen.findByRole("button", { name: "What's new" });
  expect(document.querySelector(".version")!.textContent).toBe("v0.0.0-3a74c2d · What's new");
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

test("on the PS5 the notice is text instead of a release page it can't use, with its Update button", async () => {
  const ua = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
  Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (PlayStation; PlayStation 5/13.00) AppleWebKit/605.1.15", configurable: true });
  try {
    serve("0.9.0", { tag_name: "v0.10.0", html_url: "https://github.com/Dang3rZone/Haul/releases/tag/v0.10.0" });
    await screen.findByText("Haul 0.10.0 is out.");
    screen.getByRole("button", { name: "Update" });
    expect(screen.queryByRole("link", { name: /is out/ })).toBeNull();
  } finally {
    if (ua) Object.defineProperty(window.navigator, "userAgent", ua);
    else delete (window.navigator as { userAgent?: string }).userAgent;
  }
});

function notice(version: () => string, update: () => unknown) {
  const asked: { url: string; init?: RequestInit }[] = [];
  stubFetch((url, init) => {
    asked.push({ url, init });
    if (url === "/api/update") return update();
    if (url === "/api/version") return { name: "Haul", version: version() };
  });
  const onStarted = vi.fn();
  render(<UpdateNotice update={{ version: "0.10.0", url: "x" }} current="0.9.0" onStarted={onStarted} />);
  fireEvent.click(screen.getByRole("button", { name: "Update" }));
  return { asked, onStarted };
}

test("Update has Haul update itself, then reloads once the new version answers", async () => {
  vi.useFakeTimers();
  let version = "0.9.0";
  const { asked, onStarted } = notice(() => version, () => ({ version: "0.10.0" }));
  await vi.waitFor(() => expect((screen.getByRole("button", { name: "Starting Haul 0.10.0…" }) as HTMLButtonElement).disabled).toBe(true));
  expect(asked.find((a) => a.url === "/api/update")?.init).toMatchObject({ method: "POST", headers: { "X-Haul": "1" } });
  await vi.advanceTimersByTimeAsync(2000);
  expect(onStarted).not.toHaveBeenCalled();
  version = "0.10.0";
  await vi.advanceTimersByTimeAsync(2000);
  expect(onStarted).toHaveBeenCalledOnce();
});

test("a refused update says why and can be tried again", async () => {
  const { onStarted } = notice(() => "0.9.0", () => reply({ error: "the payload manager isn't answering" }, 409));
  expect((await screen.findByRole("alert")).textContent).toBe("the payload manager isn't answering");
  expect((screen.getByRole("button", { name: "Update" }) as HTMLButtonElement).disabled).toBe(false);
  expect(onStarted).not.toHaveBeenCalled();
});

test("a new version that never answers points to the payload manager", async () => {
  vi.useFakeTimers();
  const { onStarted } = notice(() => "0.9.0", () => ({ version: "0.10.0" }));
  for (let i = 0; i < 30; i++) await vi.advanceTimersByTimeAsync(2000);
  expect((await vi.waitFor(() => screen.getByRole("alert"))).textContent).toBe("Haul 0.10.0 didn't start. Start it from your payload manager.");
  expect((screen.getByRole("button", { name: "Update" }) as HTMLButtonElement).disabled).toBe(false);
  expect(onStarted).not.toHaveBeenCalled();
});
