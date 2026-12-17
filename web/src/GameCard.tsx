import { useId, type CSSProperties, type ReactNode } from "react";
import { iconUrl, type Game } from "./api";
import { formatBytes, playedAgo, playedFor } from "./format";
import { t } from "./i18n";

const KIND = { folder: "Folder", image: "Image", package: "PKG", payload: "Payload", installed: "Installed" } as const;
const IMAGE: Record<string, string> = { exfat: "exFAT", ffpkg: "FFPKG", ffpfs: "FFPFS", ffpfsc: "FFPFSC" };
const PACKING = { plain: "Plain", lz4: "LZ4", zstd: "ZSTD" };

/** What the game is made of: a folder's packing, the image format, DLC or Update for packages, else its kind. */
const badge = (game: Game) =>
  game.packing
    ? PACKING[game.packing]
    : game.dlc
      ? "DLC"
      : game.update
        ? "Update"
        : (game.kind === "image" && IMAGE[game.path.split(".").pop()!.toLowerCase()]) || t(KIND[game.kind]);

/** A stable hue per game, so games without an icon still look different from each other. */
function hue(text: string) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) % 360;
  return h;
}

const initials = (name: string) =>
  name
    .replace(/\.[a-z0-9]+$/i, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0].toUpperCase())
    .join("");

/** alsoOn: where the other copies of this title ID are, with their versions. play: an install's Play button.
 * onInstall: a game's .pkg gets Install (#250), off while `installed`: the title is installed in the same version. */
type Props = { game: Game; size: number | null | undefined; place: string; alsoOn?: string[]; index: number; running?: boolean; play?: ReactNode; onMove: () => void; onDelete: () => void; onInstall?: () => void; installed?: boolean };

export function GameCard({ game, size, place, alsoOn = [], index, running = false, play, onMove, onDelete, onInstall, installed = false }: Props) {
  const why = useId();
  const same = useId();
  const h = hue(game.titleId ?? game.name);
  const style = { "--i": Math.min(index, 20), "--hue": h, "--hue2": (h + 40) % 360 } as CSSProperties;

  return (
    <li className={game.kind === "installed" ? "game installed" : onInstall ? "game pkg" : "game"} style={style}>
      <div className="cover">
        {game.icon ? (
          <img src={iconUrl(game)} alt="" loading="lazy" />
        ) : (
          <span className="monogram" aria-hidden="true">
            {initials(game.name) || "?"}
          </span>
        )}
        <span className={`kind kind-${game.kind}`}>{badge(game)}</span>
      </div>
      <div className="info">
        {/* In a list row the name and Playing make one line and the rest one details line under it. A card lays
            out every part on its own, so both wrappers are display: contents there. */}
        <div className="title-line">
          <span className="name">{game.name}</span>
          {running && <span className="playing">{t("Playing")}</span>}
        </div>
        <div className="details">
          <span className="place">{place}</span>
          <span className="title-id">{game.titleId}</span>
          {/* Labelled rows, so a long version or size gets its own line instead of crowding the title ID. */}
          <dl className="meta">
            {game.version && (
              <>
                <dt>{t("Version")}</dt>
                <dd className="version">v{game.version}</dd>
              </>
            )}
            <dt>{t("Size")}</dt>
            <dd className="size">{size === undefined ? "…" : size === null ? t("unknown") : formatBytes(size)}</dd>
            {game.lastPlayed && (
              <>
                <dt>{t("Last played")}</dt>
                <dd className="played">{playedAgo(game.lastPlayed)}</dd>
              </>
            )}
            {game.playTime && (
              <>
                <dt>{t("Time played")}</dt>
                <dd className="time">{playedFor(game.playTime)}</dd>
              </>
            )}
            {alsoOn.length > 0 && (
              <>
                <dt>{t("Also on")}</dt>
                <dd className="also">{alsoOn.join(", ")}</dd>
              </>
            )}
          </dl>
          {running && game.kind !== "installed" && (
            <span id={why} className="running-hint">
              {t("Close the game first")}
            </span>
          )}
          {/* Loaders mount from the console's own drives, so a parked game moves back first. */}
          {game.drive === "library" && <span className="running-hint">{t("Haul it to a console drive to play")}</span>}
          {onInstall && installed && (
            <span id={same} className="running-hint">
              {t("Installed in this version")}
            </span>
          )}
        </div>
      </div>
      {/* Installed games are tracked by the console's own database, so their files are never moved or deleted.
          They get Play instead, which other copies have in their Haul to panel. */}
      {play}
      {game.kind !== "installed" && (
        <>
          {/* Off but still focusable while the game runs, so the controller and screen readers reach the reason. */}
          {onInstall && (
            <button className="haul install" onClick={running || installed ? undefined : onInstall} aria-label={t("Install {name}", { name: game.name })} aria-disabled={running || installed || undefined} aria-describedby={running ? why : installed ? same : undefined}>
              {t("Install")}
            </button>
          )}
          <button className="haul" onClick={running ? undefined : onMove} aria-label={t("Haul {name}", { name: game.name })} aria-disabled={running || undefined} aria-describedby={running ? why : undefined}>
            Haul
          </button>
          {game.drive !== "library" && (
            <button className="haul delete" onClick={running ? undefined : onDelete} aria-label={t("Delete {name}", { name: game.name })} aria-disabled={running || undefined} aria-describedby={running ? why : undefined}>
              {t("Delete")}
            </button>
          )}
        </>
      )}
    </li>
  );
}
