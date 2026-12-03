// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../web/src/App";
import type { Drive, Game } from "../../web/src/api";

const GB = 1024 ** 3;
const drives: Drive[] = [{ id: "internal", label: "Internal", path: "/user", roots: ["/data", "/data/homebrew"], total: 800 * GB, free: 200 * GB }];
const games: Game[] = [
  { drive: "internal", kind: "folder", name: "Saros", titleId: "PPSA07632", path: "/data/PPSA07632", icon: false, size: GB, version: null },
  { drive: "internal", kind: "installed", name: "ACE COMBAT 8", titleId: "PPSA24913", path: "/user/app/PPSA24913", icon: true, size: null, version: "01.001.001" },
];

beforeEach(() => {
  vi.stubGlobal("fetch", async (url: string) => {
    const reply = (body: unknown) => new Response(JSON.stringify(body));
    if (url === "/api/drives") return reply({ drives });
    if (url === "/api/games") return reply({ games });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url.startsWith("/api/size")) return reply({ size: 90 * GB });
    return new Response("{}", { status: 404 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("installed games show with their version under an Installed filter, without a Haul button", async () => {
  render(<App />);
  const card = (await screen.findByText("ACE COMBAT 8")).closest("li")!;
  expect(within(card).getByText("Installed")).toBeTruthy();
  expect(card.querySelector(".place")!.textContent).toBe("Internal › installed");
  expect(card.querySelector(".title-id")!.textContent).toBe("PPSA24913 · v01.001.001");
  expect(within(card).queryByRole("button", { name: /Haul/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Haul Saros" })).toBeTruthy();
  expect(await within(card).findByText("90.0 GB")).toBeTruthy();

  const folders = screen.getByLabelText("Folders");
  expect(within(folders).getAllByRole("button").map((b) => b.textContent)).toEqual(["Everything2", "data1", "homebrew0", "Installed1"]);
  fireEvent.click(within(folders).getByRole("button", { name: /Installed/ }));
  expect(screen.getAllByRole("listitem").map((li) => li.querySelector(".name")!.textContent)).toEqual(["ACE COMBAT 8"]);
});
