// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { App } from "../../web/src/App";
import { reply, stubFetch } from "./stub";

afterEach(cleanup);

function serve(quit: () => Response) {
  const quits: string[] = [];
  stubFetch((url, init) => {
    if (url === "/api/quit") {
      quits.push(init?.method ?? "GET");
      return quit();
    }
    if (url === "/api/drives") return reply({ drives: [] });
    if (url === "/api/games") return reply({ games: [] });
    if (url === "/api/tasks") return reply({ tasks: [] });
    if (url === "/api/version") return reply({ name: "Haul", version: "1.0.0" });
  });
  render(<App />);
  return quits;
}

test("Quit Haul asks first, Cancel keeps Haul, and Quit stops it and says how to start it again", async () => {
  const quits = serve(() => reply({ ok: true }));
  fireEvent.click(await screen.findByRole("button", { name: "Quit Haul" }));
  expect(screen.getByRole("group", { name: "Quit Haul" }).textContent).toContain("Stop Haul?");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(quits).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Quit Haul" }));
  fireEvent.click(screen.getByRole("button", { name: "Quit" }));
  expect((await screen.findByText("Haul has stopped. Load haul.elf again to start it.")).getAttribute("role")).toBe("status");
  expect(quits).toEqual(["POST"]);
});

test("a refused quit says why and keeps the page", async () => {
  serve(() => reply({ error: "wait for the tasks to finish, then quit" }, 409));
  fireEvent.click(await screen.findByRole("button", { name: "Quit Haul" }));
  fireEvent.click(screen.getByRole("button", { name: "Quit" }));
  expect((await screen.findByRole("alert")).textContent).toBe("wait for the tasks to finish, then quit");
  expect(screen.queryByText(/Haul has stopped/)).toBeNull();
});
