import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;

beforeAll(async () => {
  server = await startServer();
});

afterAll(() => server?.stop());

test("/ serves the UI page, never cached", async () => {
  const response = await fetch(server.base + "/");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toContain('<div id="root"></div>');
});

test("the page's script is served and cached for good", async () => {
  const html = await (await fetch(server.base + "/")).text();
  const script = /src="(\/assets\/[^"]+\.js)"/.exec(html)![1];
  const response = await fetch(server.base + script);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/javascript");
  expect(response.headers.get("cache-control")).toBe("max-age=31536000, immutable");
});

test("unknown files are 404", async () => {
  expect((await fetch(server.base + "/nope.html")).status).toBe(404);
});
