import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startServer, type Server } from "./server";

let server: Server;
let root: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "haul-security-"));
  mkdirSync(join(root, "user"));
  mkdirSync(join(root, "data"));
  server = await startServer(root);
});

afterAll(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

/** fetch can't set Host, so this goes through node:http. */
function send(method: string, path: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  const { hostname, port } = new URL(server.base);
  return new Promise((done, fail) => {
    const req = request({ hostname, port, method, path, headers }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => done({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", fail);
    req.end();
  });
}

const mkdir = `/api/files/mkdir?${new URLSearchParams({ path: "", name: "x" })}`;

test("a change without the X-Haul header is refused and nothing happens", async () => {
  const path = `/api/files/mkdir?${new URLSearchParams({ path: join(root, "data"), name: "Sneaky" })}`;
  expect(await send("POST", path, {})).toEqual({ status: 403, body: '{"error":"missing X-Haul header"}' });
  expect(existsSync(join(root, "data/Sneaky"))).toBe(false);
  expect((await send("POST", path, { "X-Haul": "1" })).status).toBe(201);
  expect(existsSync(join(root, "data/Sneaky"))).toBe(true);
});

test("only an IP address or localhost is accepted as Host, for reads and changes", async () => {
  for (const host of ["192.168.1.54:8910", "127.0.0.1", "localhost:8910", "[::1]:8910"]) {
    expect((await send("GET", "/api/version", { Host: host })).status, host).toBe(200);
  }
  for (const host of ["evil.example:8910", "ps5.example", "192.168.1.54.evil.example", "[::1"]) {
    expect((await send("GET", "/api/version", { Host: host })).status, host).toBe(403);
    expect((await send("POST", mkdir, { Host: host, "X-Haul": "1" })).status, host).toBe(403);
  }
  expect((await send("GET", "/", { Host: "evil.example" })).status).toBe(403);
});
