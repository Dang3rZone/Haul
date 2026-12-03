import { beforeEach } from "vitest";

// The UI keeps its place in the URL hash, which jsdom keeps between tests in a file. Start each test clean.
beforeEach(() => {
  if (typeof window !== "undefined") window.history.replaceState(null, "", "/");
});
