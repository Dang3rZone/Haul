import { spawn } from "node:child_process";
import { resolve } from "node:path";

export type Server = { base: string; stop: () => Promise<void> };

const BINARY = resolve(process.env.HAUL_BIN ?? "haul-linux");

/** Starts the Linux build on a free port, with paths under `root`, and resolves once it listens. */
export function startServer(root = "", env: Record<string, string> = {}): Promise<Server> {
  return new Promise((done, fail) => {
    const child = spawn(BINARY, [], {
      env: { ...process.env, HAUL_PORT: "0", HAUL_ROOT: root, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error("server did not start:\n" + output));
    }, 5000);
    child.stderr.on("data", (chunk) => (output += chunk));
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const match = /listening on port (\d+)/.exec(output);
      if (!match) return;
      clearTimeout(timer);
      done({
        base: `http://127.0.0.1:${match[1]}`,
        stop: () =>
          new Promise((stopped) => {
            child.once("exit", () => stopped());
            child.kill("SIGKILL");
          }),
      });
    });
  });
}
