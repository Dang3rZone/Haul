// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { App } from "../../web/src/App";
import type { Task } from "../../web/src/api";
import { reply, stubFetch } from "./stub";

afterEach(cleanup);

const task = (id: number, state: Task["state"], error: string | null = null): Task => ({ id, from: `/data/Game${id}`, to: null, kind: "delete", state, done: 0, total: 1, error });

test("finished and failed tasks are announced in one polite live region, canceled ones aren't", async () => {
  const polls = [[task(1, "running"), task(2, "running"), task(3, "running")], [task(1, "done"), task(2, "failed", "disk full"), task(3, "canceled")]];
  stubFetch((url) => {
    if (url === "/api/drives") return reply({ drives: [{ id: "internal", label: "Internal", path: "/user", roots: ["/data"], total: 2048, free: 1024 }] });
    if (url === "/api/games") return reply({ games: [] });
    if (url === "/api/tasks") return reply({ tasks: polls.length > 1 ? polls.shift() : polls[0] });
  });
  render(<App />);
  await screen.findByRole("heading", { level: 1 });
  const region = document.querySelector(".sr-only")!;
  expect(region.getAttribute("role")).toBe("status");
  expect(region.textContent).toBe("");
  await waitFor(() => expect(region.textContent).toBe("Delete Game1 finished. Delete Game2 failed: disk full"), { timeout: 3000 });
});
