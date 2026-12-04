import { vi } from "vitest";

export const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Stubs fetch for the UI. The handler answers with a Response, a body to send as JSON, or nothing for a 404.
 * vitest.config.ts unstubs it after each test. */
export function stubFetch(handler: (url: string, init?: RequestInit) => unknown) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const answer = handler(url, init);
    return answer instanceof Response ? answer : answer === undefined ? reply({}, 404) : reply(answer);
  });
}
