// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import { isRunning, type Game } from "../../web/src/api";
import { stubFetch } from "./stub";

const folder: Game = { drive: "usb0", kind: "folder", name: "Clair", titleId: "PPSA17599", path: "/mnt/usb0/homebrew/Clair", icon: false, size: null };
const other = { ...folder, path: "/data/homebrew/Clair" };
const installed = { ...folder, kind: "installed" as const, path: "/user/app/PPSA17599" };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setVisibility("visible");
});

test.each([
  ["nothing runs", { titleId: null }, [false, false, false]],
  ["another game runs", { titleId: "PPSA00001", path: null, installed: false }, [false, false, false]],
  ["the copy is pinned down", { titleId: "PPSA17599", path: "/mnt/usb0/homebrew/Clair", installed: false }, [true, false, false]],
  ["the install runs", { titleId: "PPSA17599", path: null, installed: true }, [false, false, true]],
  ["the copy can't be pinned down", { titleId: "PPSA17599", path: null, installed: false }, [true, true, true]],
])("when %s, the cards follow the server's rule", (_, running, expected) => {
  expect([folder, other, installed].map((g) => isRunning(g, running))).toEqual(expected);
});

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
}

function serve() {
  let asked = 0;
  stubFetch((url) => {
    if (url === "/api/running") {
      asked++;
      return { titleId: null };
    }
    if (url === "/api/drives") return { drives: [] };
    if (url === "/api/games") return { games: [] };
    if (url === "/api/tasks") return { tasks: [] };
  });
  render(<App />);
  return () => asked;
}

const switchTo = (state: DocumentVisibilityState) =>
  act(() => {
    setVisibility(state);
    document.dispatchEvent(new Event("visibilitychange"));
  });

test("the page asks what runs at once, every 5 s while visible, never while hidden, and again on return", async () => {
  vi.useFakeTimers();
  const asked = serve();
  expect(asked()).toBe(1);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(asked()).toBe(2);
  // A game in front hides the page: no requests at all.
  switchTo("hidden");
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(asked()).toBe(2);
  // Back in Haul: asked right away, then every 5 s again.
  switchTo("visible");
  expect(asked()).toBe(3);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(asked()).toBe(4);
});
