import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;

beforeAll(async () => {
  server = await startServer();
});

afterAll(() => server?.stop());

test("GET /api/version returns the app name and version", async () => {
  const response = await fetch(server.base + "/api/version");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/json");
  expect(await response.json()).toEqual({ name: "Haul", version: expect.stringMatching(/^\d+\.\d+\.\d+/) });
});

test("a wrong method on a known route is 405", async () => {
  const response = await fetch(server.base + "/api/version", { method: "POST", headers: { "X-Haul": "1" } });
  expect(response.status).toBe(405);
  expect(await response.json()).toEqual({ error: "method not allowed" });
});

test("an unknown route is 404", async () => {
  const response = await fetch(server.base + "/api/nope");
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "not found" });
});
