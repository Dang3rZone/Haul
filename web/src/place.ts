const SORTS = ["size", "played", "time"] as const;
type Sort = (typeof SORTS)[number] | null;

/** Where the user is, kept in the URL hash so a refresh (or a bookmark) lands in the same place. */
export type Place = {
  view: "games" | "files" | "reclaim";
  drive: string | null;
  folder: string | null;
  q: string;
  /** The What filter: a game kind, or null for all. */
  kind: string | null;
  /** Games order: by name, "size" for biggest first, "played" for the longest not played first, or "time" for the least played first. */
  sort: Sort;
  path: string | null;
};

export function readPlace(): Place {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const view = params.get("view");
  return {
    view: view === "files" || view === "reclaim" ? view : "games",
    drive: params.get("drive"),
    folder: params.get("folder"),
    q: params.get("q") ?? "",
    kind: params.get("kind"),
    sort: SORTS.find((s) => s === params.get("sort")) ?? null,
    path: params.get("path"),
  };
}

/** Replaces the hash rather than adding history entries: Back steps back inside Haul (see useBackButton). */
export function writePlace(place: Place) {
  const params = new URLSearchParams();
  if (place.view === "files") {
    params.set("view", "files");
    if (place.path) params.set("path", place.path);
  } else if (place.view === "reclaim") {
    params.set("view", "reclaim");
  } else {
    if (place.drive) params.set("drive", place.drive);
    if (place.folder) params.set("folder", place.folder);
    if (place.q) params.set("q", place.q);
    if (place.kind) params.set("kind", place.kind);
    if (place.sort) params.set("sort", place.sort);
  }
  const hash = params.toString();
  if (window.location.hash.replace(/^#/, "") !== hash) {
    window.history.replaceState(null, "", hash ? `#${hash}` : window.location.pathname + window.location.search);
  }
}
