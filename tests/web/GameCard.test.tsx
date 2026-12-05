// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { Game } from "../../web/src/api";
import { GameCard } from "../../web/src/GameCard";

afterEach(cleanup);

const game: Game = { drive: "usb0", kind: "package", name: "Astro.pkg", titleId: "PPSA01111", path: "/mnt/usb0/Astro.pkg", icon: false, size: 1 };

test.each([
  ["a package", game, "PKG"],
  ["an exFAT image", { ...game, kind: "image" as const, path: "/mnt/usb0/Astro.exfat" }, "exFAT"],
  ["a plain folder", { ...game, kind: "folder" as const, packing: "plain" as const }, "Plain"],
  ["a zstd folder", { ...game, kind: "folder" as const, packing: "zstd" as const }, "ZSTD"],
  ["an FFPFSC image", { ...game, kind: "image" as const, path: "/mnt/usb0/Astro.FFPFSC" }, "FFPFSC"],
  ["a DLC package", { ...game, dlc: true }, "DLC"],
  ["an update package", { ...game, update: true }, "Update"],
])("labels %s", (_, g, label) => {
  const { container } = render(<GameCard game={g} size={1} place="USB 1" index={0} onMove={() => {}} />);
  expect(container.querySelector(".kind")?.textContent).toBe(label);
});

test("a size that couldn't be worked out reads unknown", () => {
  const { container } = render(<GameCard game={game} size={null} place="USB 1" index={0} onMove={() => {}} />);
  expect(container.querySelector(".size")?.textContent).toBe("unknown");
});

test("version and size are labelled rows under the title ID, and a game without a version has only Size", () => {
  const rows = (g: Game) => {
    const { container } = render(<GameCard game={g} size={102.4 * 1024 ** 3} place="Internal" index={0} onMove={() => {}} />);
    const meta = Array.from(container.querySelectorAll(".meta > *"), (e) => e.textContent);
    cleanup();
    return meta;
  };
  expect(rows({ ...game, kind: "installed", version: "01.001.001" })).toEqual(["Version", "v01.001.001", "Size", "102.4 GB"]);
  expect(rows(game)).toEqual(["Size", "102.4 GB"]);
});
