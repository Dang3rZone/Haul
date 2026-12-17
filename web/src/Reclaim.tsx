import { useEffect, useRef, useState } from "react";
import { cleanLeftover, confirmLanguages, fetchLeftovers, isNewer, isRunning, restoreLanguages, trimmable, uninstallGame, type Drive, type Game, type Languages, type Leftover, type Running } from "./api";
import { shoulder } from "./close";
import { Modal, RemoveLanguages } from "./FileActions";
import { daysSince, formatBytes, playedAgo, playedFor } from "./format";
import { t } from "./i18n";

type Props = {
  drives: Drive[];
  /** Copies of one title, two or more each (App's Also on groups). */
  groups: Game[][];
  sizeOf: (game: Game) => number | null | undefined;
  placeOf: (game: Game) => string;
  running: Running | null;
  onDelete: (game: Game) => void;
  /** Every game, reloaded after each task: the trimmable folders get a Languages row. */
  games: Game[];
  /** Their languages by path, as App asks for them. */
  languages: Record<string, Languages>;
  /** Tells the dock a task was queued. */
  onQueued: () => void;
  /** Every game package on the console's drives and in the library, DLC and updates left out. */
  packages: Game[];
  /** Opens the Haul to panel for a .pkg, set only while a library answers. */
  onPark?: (pkg: Game) => void;
  /** Lists the games again, after an uninstall. */
  onUninstalled: () => void;
};

/** Removing languages can crash a game, so Reclaim only suggests it where the win is real, not for an app's
 * few MB of locale files. Info still offers it. */
const MIN_TRIM = 100 * 1024 * 1024;

/** An install last played longer ago than this is suggested for uninstalling (#68). */
const STALE_DAYS = 30;

/** A copy with why it has to stay, or null when it's free to go. */
type Copy = { game: Game; why: string | null };

/** Newest version first, a copy with none counts as oldest, and size breaks a tie. */
const versionOrder = (a?: string | null, b?: string | null) => (a && b ? (isNewer(a, b) ? 1 : isNewer(b, a) ? -1 : 0) : (a ? 1 : 0) - (b ? 1 : 0));

/** Lists what Haul found can go. Duplicates: a copy is free unless it's installed, running or mounted by a
 * loader. When every copy of a title is free, the newest one is kept, so the game itself never goes. A title
 * with nothing free is left out. Languages: what removing a game's languages frees (all with files but the
 * default and the console's), or the removed ones waiting for Confirm. Leftovers: what's left of games that are
 * gone, from the server, one press each. Not played in the last month: installs last played over STALE_DAYS ago, to uninstall
 * (saves stay). One with no last played record may be new, so it's left out. */
export function Reclaim({ drives, groups, sizeOf, placeOf, running, onDelete, games, languages, onQueued, packages, onPark, onUninstalled }: Props) {
  const [driveId, setDriveId] = useState<string | null>(null);
  const [leftovers, setLeftovers] = useState<Leftover[]>([]);
  const [cleaning, setCleaning] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [picking, setPicking] = useState<Game | null>(null);
  const [removing, setRemoving] = useState<Game | null>(null);
  const [uninstalling, setUninstalling] = useState<string | null>(null);
  const load = () => fetchLeftovers().then(setLeftovers, () => setLeftovers([]));
  // Again after each task, which can leave or clear one.
  useEffect(() => {
    load();
  }, [games]);
  const act = (key: string, call: Promise<unknown>) => call.then(onQueued, (err: Error) => setErrors((e) => ({ ...e, [key]: err.message })));
  const clean = (id: string) => {
    setCleaning(id);
    cleanLeftover(id)
      .catch((err: Error) => setErrors((e) => ({ ...e, [id]: err.message })))
      .then(load)
      .then(() => setCleaning(null));
  };
  const why = (g: Game) => (g.kind === "installed" ? "Installed" : isRunning(g, running) ? "Playing" : g.mounted ? "Mounted" : null);
  const titles = groups.map((group): Copy[] => {
    const copies = group.map((game): Copy => ({ game, why: why(game) }));
    if (copies.every((c) => !c.why)) {
      const kept = copies.reduce((best, c) => (versionOrder(c.game.version, best.game.version) || (sizeOf(c.game) ?? -1) - (sizeOf(best.game) ?? -1)) > 0 ? c : best);
      kept.why = "Kept";
    }
    return copies;
  });
  const folders = games.filter(trimmable);
  const checking = folders.filter((g) => !languages[g.path]).length;
  const trims = folders.flatMap((game) => {
    const langs = languages[game.path];
    if (!langs) return [];
    const removable = langs.languages.filter((l) => l.size && !l.default && l.tag !== langs.console);
    const frees = langs.shelf ? langs.shelf.size : removable.reduce((sum, l) => sum + l.size!, 0);
    const named = (tag: string) => langs.languages.find((l) => l.tag === tag)?.name ?? tag;
    const note = langs.shelf
      ? t("{languages} removed. Start the game once, then Confirm.", { languages: langs.shelf.languages.map(named).join(", ") })
      : t(removable.length === 1 ? "{n} language to remove" : "{n} languages to remove", { n: removable.length });
    return langs.shelf || frees >= MIN_TRIM ? [{ game, langs, frees, note }] : [];
  });
  trims.sort((a, b) => b.frees - a.frees);
  const stale = games.filter((g) => g.kind === "installed" && g.lastPlayed && daysSince(g.lastPlayed) > STALE_DAYS);
  stale.sort((a, b) => (sizeOf(b) ?? -1) - (sizeOf(a) ?? -1));
  // Where the game comes back from: a .pkg on a console drive first, since that's what a loader can see.
  const pkgOf = (g: Game) => packages.filter((p) => p.titleId === g.titleId).sort((a, b) => (a.drive === "library" ? 1 : 0) - (b.drive === "library" ? 1 : 0))[0];
  const uninstall = (g: Game) => {
    setRemoving(null);
    setUninstalling(g.path);
    uninstallGame(g.titleId!)
      .then(onUninstalled, (err: Error) => setErrors((e) => ({ ...e, [g.path]: err.message })))
      .then(() => setUninstalling(null));
  };
  const free = titles.flat().filter((c) => !c.why);
  const freeOn = (id: string | null) => free.filter((c) => !id || c.game.drive === id);
  const leftOn = (id: string | null) => leftovers.filter((l) => !id || l.drive === id);
  const trimOn = (id: string | null) => trims.filter((t) => !id || t.game.drive === id);
  const staleOn = (id: string | null) => stale.filter((g) => !id || g.drive === id);
  const total = (id: string | null) =>
    formatBytes(
      freeOn(id).reduce((sum, c) => sum + (sizeOf(c.game) ?? 0), 0) +
        leftOn(id).reduce((sum, l) => sum + l.size, 0) +
        trimOn(id).reduce((sum, t) => sum + t.frees, 0) +
        staleOn(id).reduce((sum, g) => sum + (sizeOf(g) ?? 0), 0),
    );
  // Drives with nothing to free are hidden, except the one picked, like the kind chips in Games.
  const chips = [
    null,
    ...drives.map((d) => d.id).filter((id) => id === driveId || freeOn(id).length > 0 || leftOn(id).length > 0 || trimOn(id).length > 0 || staleOn(id).length > 0),
  ];
  const shown = titles.filter((copies) => copies.some((c) => !c.why && (!driveId || c.game.drive === driveId)));
  const shownLeft = leftOn(driveId);
  const shownTrims = trimOn(driveId);
  const shownStale = staleOn(driveId);

  // L1 and R1 step through the chips, as they step through drives in Games.
  const step = useRef<(by: number) => void>(() => {});
  step.current = (by) => setDriveId(chips[(chips.indexOf(driveId) + by + chips.length) % chips.length]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const by = shoulder(e);
      if (by) {
        e.preventDefault();
        step.current(by);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <header className="toolbar">
        <h1>{t("Reclaim")}</h1>
      </header>
      <div className="kinds" aria-label={t("Drives")}>
        {chips.map((id) => (
          <button key={id || "all"} aria-pressed={driveId === id} onClick={() => setDriveId(id)}>
            {id ? drives.find((d) => d.id === id)!.label : t("All")}
            <span className="count">{total(id)}</span>
          </button>
        ))}
      </div>
      {shownStale.length > 0 && (
        <>
          <h2 className="section-title">{t("Not played in the last month")}</h2>
          <ul className="dupes">
            <li className="dupe">
              <ul>
                {shownStale.map((g) => {
                  const size = sizeOf(g);
                  const pkg = pkgOf(g);
                  const when = playedAgo(g.lastPlayed!).toLowerCase();
                  return (
                    <li key={g.path} className="copy leftover trim">
                      <span className="place">
                        {g.name} <span className="title-id">{g.titleId}</span>
                        <span className="note">
                          {errors[g.path] ||
                            (g.playTime
                              ? t("{place}, last played {when}, played {time}", { place: placeOf(g), when, time: playedFor(g.playTime) })
                              : t("{place}, last played {when}", { place: placeOf(g), when }))}
                        </span>
                      </span>
                      <span className="size">{typeof size === "number" ? formatBytes(size) : ""}</span>
                      {isRunning(g, running) ? (
                        <span className="why">{t("Playing")}</span>
                      ) : (
                        <span className="actions">
                          {onPark && pkg && pkg.drive !== "library" && (
                            <button onClick={() => onPark(pkg)} aria-label={t("Park {name}'s .pkg in the library", { name: g.name })}>
                              {t("Park .pkg")}
                            </button>
                          )}
                          <button className="danger" disabled={uninstalling !== null} onClick={() => setRemoving(g)} aria-label={t("Uninstall {name}", { name: g.name })}>
                            {uninstalling === g.path ? t("Uninstalling…") : t("Uninstall")}
                          </button>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </li>
          </ul>
        </>
      )}
      <h2 className="section-title">{t("Duplicates")}</h2>
      <ul className="dupes">
        {shown.map((copies) => (
          <li key={copies[0].game.titleId} className="dupe">
            <p className="name">
              {copies[0].game.name} <span className="title-id">{copies[0].game.titleId}</span>
              {copies[0].game.lastPlayed && <span className="played">{t("Last played {when}", { when: playedAgo(copies[0].game.lastPlayed).toLowerCase() })}</span>}
            </p>
            <ul>
              {copies.map(({ game, why }) => {
                const size = sizeOf(game);
                return (
                  <li key={game.path} className="copy">
                    <span className="place">{placeOf(game) + (game.version ? ` v${game.version}` : "")}</span>
                    <span className="size">{typeof size === "number" ? formatBytes(size) : ""}</span>
                    {why ? (
                      <span className="why">{t(why)}</span>
                    ) : (
                      <button className="danger" onClick={() => onDelete(game)} aria-label={t("Delete {name} on {place}", { name: game.name, place: placeOf(game) })}>
                        {t("Delete")}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
      {(shownTrims.length > 0 || checking > 0) && (
        <>
          <h2 className="section-title">{t("Languages")}</h2>
          {checking > 0 && <p aria-busy="true">{t(checking === 1 ? "Checking {n} game…" : "Checking {n} games…", { n: checking })}</p>}
          <ul className="dupes">
            <li className="dupe">
              <ul>
                {shownTrims.map(({ game, langs, frees, note }) => (
                  <li key={game.path} className="copy leftover trim">
                    <span className="place">
                      {game.name} <span className="title-id">{game.titleId}</span>
                      <span className="note">{errors[game.path] || `${placeOf(game)}, ${note}`}</span>
                    </span>
                    <span className="size">{formatBytes(frees)}</span>
                    {isRunning(game, running) ? (
                      <span className="why">{t("Playing")}</span>
                    ) : langs.shelf ? (
                      <span className="actions">
                        <button onClick={() => act(game.path, restoreLanguages(game.path))} aria-label={t("Put back {name}'s languages", { name: game.name })}>
                          {t("Put back")}
                        </button>
                        <button className="danger" onClick={() => act(game.path, confirmLanguages(game.path))} aria-label={t("Confirm {name}'s removed languages", { name: game.name })}>
                          {t("Confirm")}
                        </button>
                      </span>
                    ) : (
                      <span className="actions">
                        <button onClick={() => setPicking(game)} aria-label={t("Remove languages from {name}", { name: game.name })}>
                          {t("Remove languages…")}
                        </button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </li>
          </ul>
        </>
      )}
      {shownLeft.length > 0 && (
        <>
          <h2 className="section-title">{t("Leftovers")}</h2>
          <ul className="dupes">
            <li className="dupe">
              <ul>
                {shownLeft.map((l) => (
                  <li key={l.titleId || l.path} className="copy leftover">
                    <span className="place">
                      {l.name || t("Unknown game")} <span className="title-id">{l.titleId}</span>
                      <span className="note">
                        {errors[l.titleId || l.path!] || t(l.kind === "registration" ? "Tile of a deleted game" : l.kind === "languages" ? "Removed languages of a deleted game" : "Left by a deleted game")}
                      </span>
                    </span>
                    <span className="size">{formatBytes(l.size)}</span>
                    <button
                      className="danger"
                      disabled={cleaning !== null}
                      onClick={() => (l.path ? act(l.path, confirmLanguages(l.path)) : clean(l.titleId))}
                      aria-label={t("Delete what's left of {name}", { name: l.name || l.titleId })}
                    >
                      {cleaning === l.titleId ? t("Deleting…") : t("Delete")}
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          </ul>
        </>
      )}
      {shown.length === 0 && shownLeft.length === 0 && shownTrims.length === 0 && shownStale.length === 0 && checking === 0 && <p className="empty">{t("Nothing to free here.")}</p>}
      {removing && <ConfirmUninstall game={removing} size={sizeOf(removing)} pkg={pkgOf(removing)} placeOf={placeOf} onConfirm={() => uninstall(removing)} onClose={() => setRemoving(null)} />}
      {picking && languages[picking.path] && (
        <Modal label={t("Remove languages: {name}", { name: picking.name })} onClose={() => setPicking(null)}>
          <RemoveLanguages
            path={picking.path}
            langs={languages[picking.path]}
            size={picking.packing === "zstd" ? (sizeOf(picking) ?? null) : null}
            onQueued={() => {
              setPicking(null);
              onQueued();
            }}
            onBack={() => setPicking(null)}
          />
        </Modal>
      )}
    </>
  );
}

type ConfirmUninstallProps = { game: Game; size: number | null | undefined; pkg?: Game; placeOf: (game: Game) => string; onConfirm: () => void; onClose: () => void };

/** Says what comes back and how before an install goes: its .pkg Haul found, or that there's none. */
function ConfirmUninstall({ game, size, pkg, placeOf, onConfirm, onClose }: ConfirmUninstallProps) {
  return (
    <Modal label={t("Uninstall {name}", { name: game.name })} onClose={onClose}>
      <h2>{t("Uninstall {name}?", { name: game.name })}</h2>
      <p className="warning-text">
        {typeof size === "number" ? `${t("Frees {size}.", { size: formatBytes(size) })} ` : ""}
        {t("Saves stay.")}{" "}
        {pkg ? t("Reinstall it from Haul any time, from the .pkg on {place}.", { place: placeOf(pkg) }) : t("Haul found no .pkg for this game, so you'd need to get it again to reinstall.")}
      </p>
      {pkg && pkg.drive !== "library" && <p className="now">{t("A loader may show the game again from its .pkg.")}</p>}
      <div className="modal-buttons">
        <button onClick={onClose} autoFocus>
          {t("Keep it")}
        </button>
        <button className="danger solid" onClick={onConfirm}>
          {t("Uninstall")}
        </button>
      </div>
    </Modal>
  );
}
