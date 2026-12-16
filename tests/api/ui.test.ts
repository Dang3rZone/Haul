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

test("the PC setup script is served with Windows line endings, its PowerShell after the cmd lines", async () => {
  const response = await fetch(server.base + "/haul-pc.cmd");
  expect(response.status).toBe(200);
  const script = await response.text();
  expect(script.startsWith("@echo off\r\n")).toBe(true);
  expect(script).toContain("\r\nexit /b\r\n#ps1\r\n");
});

test("unknown files are 404", async () => {
  expect((await fetch(server.base + "/nope.html")).status).toBe(404);
});

test("the page asks for the tab icon, which only the PS5 build has", async () => {
  // The icon is the Media tab tile's icon0.png, built into the PS5 binary only, so Linux answers 404.
  expect(await (await fetch(server.base + "/")).text()).toContain('<link rel="icon" type="image/png" href="/favicon.png"');
  expect((await fetch(server.base + "/favicon.png")).status).toBe(404);
});
