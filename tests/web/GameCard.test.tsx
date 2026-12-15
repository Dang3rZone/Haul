// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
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
  const { container } = render(<GameCard game={g} size={1} place="USB 1" index={0} onMove={() => {}} onDelete={() => {}} />);
  expect(container.querySelector(".kind")?.textContent).toBe(label);
});

test("a size that couldn't be worked out reads unknown", () => {
  const { container } = render(<GameCard game={game} size={null} place="USB 1" index={0} onMove={() => {}} onDelete={() => {}} />);
  expect(container.querySelector(".size")?.textContent).toBe("unknown");
});

test("version and size are labelled rows under the title ID, and a game without a version has only Size", () => {
  const rows = (g: Game) => {
    const { container } = render(<GameCard game={g} size={102.4 * 1024 ** 3} place="Internal" index={0} onMove={() => {}} onDelete={() => {}} />);
    const meta = Array.from(container.querySelectorAll(".meta > *"), (e) => e.textContent);
    cleanup();
    return meta;
  };
  expect(rows({ ...game, kind: "installed", version: "01.001.001" })).toEqual(["Version", "v01.001.001", "Size", "102.4 GB"]);
  expect(rows(game)).toEqual(["Size", "102.4 GB"]);
});

test("the running copy reads Playing and can't be hauled until the game is closed, which its buttons say", () => {
  const moved: string[] = [];
  const { container, getByRole } = render(<GameCard game={game} size={1} place="USB 1" index={0} running onMove={() => moved.push("move")} onDelete={() => moved.push("delete")} />);
  expect(container.querySelector(".playing")?.textContent).toBe("Playing");
  // On the name's line, so it never shifts the details in a list row.
  expect(container.querySelector(".title-line .playing")).not.toBeNull();
  for (const name of ["Haul Astro.pkg", "Delete Astro.pkg"]) {
    const button = getByRole("button", { name }) as HTMLButtonElement;
    // Focusable, off, and its reason on screen rather than only on hover.
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe("Close the game first");
    fireEvent.click(button);
  }
  expect(moved).toEqual([]);
});

test("an installed game that runs reads Playing too, and has no Haul or Delete", () => {
  const { container, queryAllByRole } = render(<GameCard game={{ ...game, kind: "installed" }} size={1} place="Internal" index={0} running onMove={() => {}} onDelete={() => {}} />);
  expect(container.querySelector(".playing")?.textContent).toBe("Playing");
  expect(queryAllByRole("button")).toEqual([]);
});

test("a game that isn't running has no Playing label and can be hauled", () => {
  const { container, getByRole } = render(<GameCard game={game} size={1} place="USB 1" index={0} onMove={() => {}} onDelete={() => {}} />);
  expect(container.querySelector(".playing")).toBeNull();
  expect((getByRole("button", { name: "Haul Astro.pkg" }) as HTMLButtonElement).disabled).toBe(false);
});

test.each([
  ["an image asks for its icon by its title ID", { ...game, kind: "image" as const, path: "/mnt/usb0/Saros.exfat", icon: true }, "/api/icon?path=%2Fmnt%2Fusb0%2FSaros.exfat&id=PPSA01111"],
  ["a package asks by its path only", { ...game, icon: true }, "/api/icon?path=%2Fmnt%2Fusb0%2FAstro.pkg"],
])("%s", (_, g, src) => {
  const { container } = render(<GameCard game={g} size={1} place="USB 1" index={0} onMove={() => {}} onDelete={() => {}} />);
  expect(container.querySelector("img")?.getAttribute("src")).toBe(src);
});
