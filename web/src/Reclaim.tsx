import { useEffect, useRef, useState } from "react";
import { cleanLeftover, confirmLanguages, fetchLeftovers, isNewer, isRunning, restoreLanguages, trimmable, type Drive, type Game, type Languages, type Leftover, type Running } from "./api";
import { shoulder } from "./close";
import { Modal, RemoveLanguages } from "./FileActions";
import { formatBytes, playedAgo } from "./format";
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
};

/** Removing languages can crash a game, so Reclaim only suggests it where the win is real, not for an app's
 * few MB of locale files. Info still offers it. */
const MIN_TRIM = 100 * 1024 * 1024;

/** A copy with why it has to stay, or null when it's free to go. */
type Copy = { game: Game; why: string | null };

/** Newest version first, a copy with none counts as oldest, and size breaks a tie. */
const versionOrder = (a?: string | null, b?: string | null) => (a && b ? (isNewer(a, b) ? 1 : isNewer(b, a) ? -1 : 0) : (a ? 1 : 0) - (b ? 1 : 0));

/** Lists what Haul found can go. Duplicates: a copy is free unless it's installed, running or mounted by a
 * loader. When every copy of a title is free, the newest one is kept, so the game itself never goes. A title
 * with nothing free is left out. Languages: what removing a game's languages frees (all with files but the
 * default and the console's), or the removed ones waiting for Confirm. Leftovers: what's left of games that are
 * gone, from the server, one press each. */
export function Reclaim({ drives, groups, sizeOf, placeOf, running, onDelete, games, languages, onQueued }: Props) {
  const [driveId, setDriveId] = useState<string | null>(null);
  const [leftovers, setLeftovers] = useState<Leftover[]>([]);
  const [cleaning, setCleaning] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [picking, setPicking] = useState<Game | null>(null);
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
  const free = titles.flat().filter((c) => !c.why);
  const freeOn = (id: string | null) => free.filter((c) => !id || c.game.drive === id);
  const leftOn = (id: string | null) => leftovers.filter((l) => !id || l.drive === id);
  const trimOn = (id: string | null) => trims.filter((t) => !id || t.game.drive === id);
  const total = (id: string | null) =>
    formatBytes(
      freeOn(id).reduce((sum, c) => sum + (sizeOf(c.game) ?? 0), 0) + leftOn(id).reduce((sum, l) => sum + l.size, 0) + trimOn(id).reduce((sum, t) => sum + t.frees, 0),
    );
  // Drives with nothing to free are hidden, except the one picked, like the kind chips in Games.
  const chips = [null, ...drives.map((d) => d.id).filter((id) => id === driveId || freeOn(id).length > 0 || leftOn(id).length > 0 || trimOn(id).length > 0)];
  const shown = titles.filter((copies) => copies.some((c) => !c.why && (!driveId || c.game.drive === driveId)));
  const shownLeft = leftOn(driveId);
  const shownTrims = trimOn(driveId);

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
      {shown.length === 0 && shownLeft.length === 0 && shownTrims.length === 0 && checking === 0 && <p className="empty">{t("Nothing to free here.")}</p>}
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
