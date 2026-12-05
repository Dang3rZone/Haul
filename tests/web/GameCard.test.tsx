// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { Game } from "../../web/src/api";
import { GameCard } from "../../web/src/GameCard";

afterEach(cleanup);

const game: Game = { drive: "usb0", kind: "package", name: "Astro.pkg", titleId: "PPSA01111", path: "/mnt/usb0/Astro.pkg", icon: false, size: 1 };

test.each([
  ["a package", game, "Package"],
  ["a DLC package", { ...game, dlc: true }, "DLC"],
])("labels %s", (_, g, label) => {
  const { container } = render(<GameCard game={g} size={1} place="USB 1" index={0} onMove={() => {}} />);
  expect(container.querySelector(".kind")?.textContent).toBe(label);
});

test("a size that couldn't be worked out reads unknown", () => {
  const { container } = render(<GameCard game={game} size={null} place="USB 1" index={0} onMove={() => {}} />);
  expect(container.querySelector(".size")?.textContent).toBe("unknown");
});
