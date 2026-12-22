import { Fragment, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ClipboardPaste, Copy, Download, Eye, FolderPlus, FolderUp, Info, Pencil, Pin as PinIcon, PinOff, Scissors, Trash2, Upload, X } from "lucide-react";
import {
  ApiError,
  confirmLanguages,
  fetchFolderInfo,
  fetchLanguages,
  gameFile,
  onPs5,
  removeLanguages,
  restoreLanguages,
  type FileEntry,
  type FolderInfo,
  type Language,
  type Languages,
  type Pin,
} from "./api";
import { useClose, useDialogFocus } from "./close";
import { formatBytes } from "./format";
import { LoaderWarning } from "./LoaderWarning";
import { t } from "./i18n";
import { IconButton } from "./IconButton";

export type Selected = { path: string; entry: FileEntry };
/** Copied, or cut to be moved. */
export type Clip = Selected & { cut: boolean };

type BarProps = {
  selected: Selected | null;
  /** The deepest open folder accepts new folders and pastes. */
  canAdd: boolean;
  clipboard: Clip | null;
  onNewFolder: () => void;
  /** A file picked from this device, or a folder's files, to upload into the open folder. */
  onUpload: (item: File | File[]) => void;
  onRename: () => void;
  onCopy: () => void;
  onCut: () => void;
  onCancelCopy: () => void;
  onView: () => void;
  onInfo: () => void;
  onPaste: () => void;
  /** The open folder is a pinned destination. */
  pinned: boolean;
  onPin: () => void;
  onDelete: () => void;
};

/** Actions for the selected item and the open folder. Only game drives can be changed, and the
 * buttons say so by being disabled elsewhere. */
export function ActionBar({ selected, canAdd, clipboard, onNewFolder, onUpload, onRename, onCopy, onCut, onCancelCopy, onView, onInfo, onPaste, pinned, onPin, onDelete }: BarProps) {
  const canChange = !!selected?.entry.writable;
  const isFile = !!selected && !selected.entry.folder && !selected.entry.link;
  const picker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement>(null);
  const picked = (e: ChangeEvent<HTMLInputElement>, take: (files: File[]) => void) => {
    const files = Array.from(e.target.files ?? []);
    // Cleared, so picking the same file or folder again (to resume it) fires again.
    e.target.value = "";
    take(files);
  };
  return (
    <div className="actions" role="toolbar" aria-label={t("File actions")}>
      <button onClick={onView} disabled={!isFile}>
        <Eye aria-hidden="true" />
        {t("View")}
      </button>
      {/* Folders are measured only on game drives, the same rule as folder downloads. Game files anywhere. */}
      <button onClick={onInfo} disabled={!(isFile ? gameFile(selected!.entry.name) : selected?.entry.folder && selected.entry.downloadable)}>
        <Info aria-hidden="true" />
        {t("Info")}
      </button>
      {/* A plain GET the browser downloads itself, so it can pause and resume it. */}
      <form method="get" action="/api/files/download" target={DOWNLOAD_FRAME}>
        <input type="hidden" name="path" value={selected?.path ?? ""} />
        <button type="submit" disabled={!selected?.entry.downloadable}>
          <Download aria-hidden="true" />
          {t("Download")}
        </button>
      </form>
      <button onClick={onNewFolder} disabled={!canAdd}>
        <FolderPlus aria-hidden="true" />
        {t("New folder")}
      </button>
      {/* The PS5's browser has nothing to upload from. */}
      {!onPs5() && (
        <>
          <button onClick={() => picker.current?.click()} disabled={!canAdd}>
            <Upload aria-hidden="true" />
            {t("Upload file")}
          </button>
          <button onClick={() => folderPicker.current?.click()} disabled={!canAdd}>
            <FolderUp aria-hidden="true" />
            {t("Upload folder")}
          </button>
          <input ref={picker} type="file" hidden aria-label={t("File to upload")} onChange={(e) => picked(e, (files) => files[0] && onUpload(files[0]))} />
          <input ref={folderPicker} type="file" hidden {...{ webkitdirectory: "" }} aria-label={t("Folder to upload")} onChange={(e) => picked(e, onUpload)} />
        </>
      )}
      {/* Pins the open folder, where New folder and Paste go, as a paste destination. */}
      <button onClick={onPin} disabled={!canAdd && !pinned}>
        {pinned ? <PinOff aria-hidden="true" /> : <PinIcon aria-hidden="true" />}
        {pinned ? t("Unpin here") : t("Pin here")}
      </button>
      <button onClick={onRename} disabled={!canChange}>
        <Pencil aria-hidden="true" />
        {t("Rename")}
      </button>
      <button onClick={onCopy} disabled={!selected}>
        <Copy aria-hidden="true" />
        {t("Copy")}
      </button>
      <button onClick={onCut} disabled={!canChange}>
        <Scissors aria-hidden="true" />
        {t("Cut")}
      </button>
      {/* A copy stays until it's cancelled, so it can be pasted more than once. A cut goes with its paste. */}
      <span className={clipboard ? "paste-group armed" : "paste-group"}>
        <button onClick={onPaste} disabled={!canAdd || !clipboard}>
          <ClipboardPaste aria-hidden="true" />
          {clipboard ? t("Paste {name}", { name: clipboard.entry.name }) : t("Paste")}
        </button>
        {clipboard && (
          <IconButton className="cancel-copy" onClick={onCancelCopy} label={clipboard.cut ? t("Cancel moving {name}", { name: clipboard.entry.name }) : t("Cancel copying {name}", { name: clipboard.entry.name })}>
            <X aria-hidden="true" />
          </IconButton>
        )}
      </span>
      <button className="danger" onClick={onDelete} disabled={!canChange}>
        <Trash2 aria-hidden="true" />
        {t("Delete")}
      </button>
      <span className="selected-name">{selected ? selected.entry.name : t("Select a file or folder")}</span>
    </div>
  );
}

/** Pinned folders, shown while something is copied or cut: one press pastes there. A pin whose folder is
 * gone shows as missing and can only be unpinned. Full paths, since many drives have a homebrew folder. */
export function PinnedFolders({ pins, onPaste, onUnpin }: { pins: Pin[]; onPaste: (path: string) => void; onUnpin: (path: string) => void }) {
  return (
    <div className="actions" role="toolbar" aria-label={t("Pinned folders")}>
      {pins.map((pin) => (
        <span key={pin.path} className="paste-group armed">
          <button onClick={() => onPaste(pin.path)} disabled={pin.missing} title={t("Paste into {path}", { path: pin.path })}>
            <PinIcon aria-hidden="true" />
            {pin.missing ? t("{path} (missing)", { path: pin.path }) : pin.path}
          </button>
          <IconButton className="cancel-copy" onClick={() => onUnpin(pin.path)} label={t("Unpin {path}", { path: pin.path })}>
            <X aria-hidden="true" />
          </IconButton>
        </span>
      ))}
    </div>
  );
}

/** A small centred dialog that closes on Esc or a click outside. While one is open the page gets `dialog-open`,
 * which stops the scrolling areas behind it: the PS5 browser draws their scroll bars over any dialog. It's drawn
 * at the end of the page, so one opened from a card isn't held inside the card or covered by the next one. */
export function Modal({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useClose(onClose);
  useDialogFocus(box);
  useEffect(() => {
    document.documentElement.classList.add("dialog-open");
    return () => {
      if (!document.querySelector(".modal")) document.documentElement.classList.remove("dialog-open");
    };
  }, []);
  return createPortal(
    <div className="backdrop" onClick={onClose} data-testid="backdrop">
      <div ref={box} className="modal" role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Where downloads open, so Haul's page never navigates: a navigation stopped a running upload in Edge. A file
 * arrives as an attachment and leaves the frame as it was. An error answer loads into it as JSON (same origin,
 * so it can be read) and is shown here. */
export const DOWNLOAD_FRAME = "haul-download";

export function DownloadFrame() {
  const [error, setError] = useState<string | null>(null);
  const read = (frame: HTMLIFrameElement) => {
    try {
      const body = JSON.parse(frame.contentDocument?.body?.textContent ?? "");
      if (body.error) setError(body.error);
    } catch {
      // The empty frame, or a page that isn't an error answer.
    }
  };
  return (
    <>
      <iframe name={DOWNLOAD_FRAME} title={t("Downloads")} hidden onLoad={(e) => read(e.currentTarget)} />
      {error && (
        <Modal label={t("Could not download")} onClose={() => setError(null)}>
          <h2>{t("Could not download")}</h2>
          <p role="alert">{error}</p>
          <div className="modal-buttons">
            <button className="primary" autoFocus onClick={() => setError(null)}>
              OK
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

/** Why a queued call failed, in words. */
const failure = (e: Error) =>
  e instanceof ApiError && e.body.error === "not enough space" ? t("Not enough space: needs {need}, {free} free.", { need: formatBytes(e.body.need ?? 0), free: formatBytes(e.body.free ?? 0) }) : e.message;

/** Picks the languages the game folder `path` keeps (#172, #164): ticked ones stay, and the default and the
 * console's always do. `size` is the game's size when the removal rewrites packs and so needs space, else null.
 * Info and Reclaim open it. */
export function RemoveLanguages({ path, langs, size, onQueued, onBack }: { path: string; langs: Languages; size: number | null; onQueued: () => void; onBack: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const fixed = (l: Language) => l.default || l.tag === langs.console;
  const shown = langs.languages.filter((l) => l.size).sort((a, b) => b.size! - a.size!);
  const [keep, setKeep] = useState(() => new Set(shown.filter(fixed).map((l) => l.tag)));
  const removed = shown.filter((l) => !keep.has(l.tag));
  const frees = removed.reduce((n, l) => n + l.size!, 0);
  const toggle = (tag: string) =>
    setKeep((old) => {
      const next = new Set(old);
      if (!next.delete(tag)) next.add(tag);
      return next;
    });
  return (
    <>
      <h2>{t("Remove languages")}</h2>
      <p>{t("Ticked languages stay. The default and the console's language always do.")}</p>
      <div className="langs">
        {shown.map((l) => (
          <label key={l.tag}>
            <input type="checkbox" checked={keep.has(l.tag)} disabled={fixed(l)} onChange={() => toggle(l.tag)} />
            {`${l.name} (${l.tag})`}
            <span>{formatBytes(l.size!)}</span>
          </label>
        ))}
      </div>
      <p>
        {removed.length ? t("Frees {size} once you confirm. Start the game once before you do.", { size: formatBytes(frees) }) : t("Untick the languages to remove.")}
        {size !== null && ` ${t("Needs about {size} free on this drive while it works.", { size: formatBytes(size - frees) })}`}
      </p>
      <p>{t("Until you confirm or put them back, the game can crash if a removed language is picked in its settings.")}</p>
      {error && <p role="alert">{error}</p>}
      <div className="modal-buttons">
        <button onClick={onBack}>{t("Back")}</button>
        <button className="primary" autoFocus disabled={!removed.length} onClick={() => removeLanguages(path, removed.map((l) => l.tag)).then(onQueued, (e: Error) => setError(failure(e)))}>
          {t("Remove")}
        </button>
      </div>
    </>
  );
}

/** A folder's size, file count and game (with a game folder's languages), measured when opened, or a game file's
 * size and game. Only reads, so it works in /user/app too. A zstd or plain game's languages can be removed here, and
 * removed ones confirmed or put back. */
export function InfoDialog({ target, onClose, onQueued }: { target: Selected; onClose: () => void; onQueued?: () => void }) {
  const [info, setInfo] = useState<FolderInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [langs, setLangs] = useState<Languages>({ languages: [], packing: "plain", console: null, shelf: null });
  const [picking, setPicking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    fetchFolderInfo(target.path).then(setInfo, (e: Error) => setError(e.message));
  }, [target.path]);
  const game = info && info.game;
  // A game folder's languages come after Info's own walk, so theirs reads what the console just cached.
  useEffect(() => {
    if (game && target.entry.folder) fetchLanguages(target.path).then(setLangs, () => {});
  }, [game, target.entry.folder, target.path]);
  const queue = (call: Promise<unknown>) =>
    call.then(
      () => {
        onQueued?.();
        onClose();
      },
      (e: Error) => setFailed(failure(e)),
    );
  const sized = langs.languages.length > 0 && langs.languages[0].size !== null;
  const held = langs.languages.filter((l) => l.size).sort((a, b) => b.size! - a.size!);
  const removable = langs.packing !== "lz4" && !langs.shelf && sized && held.some((l) => !l.default && l.tag !== langs.console);
  const named = (tag: string) => {
    const l = langs.languages.find((l) => l.tag === tag);
    return l ? `${l.name} (${tag})` : tag;
  };
  if (picking && info)
    return (
      <Modal label={t("Info: {name}", { name: target.entry.name })} onClose={onClose}>
        <RemoveLanguages
          path={target.path}
          langs={langs}
          size={langs.packing === "zstd" ? info.size : null}
          onQueued={() => {
            onQueued?.();
            onClose();
          }}
          onBack={() => setPicking(false)}
        />
      </Modal>
    );
  return (
    <Modal label={t("Info: {name}", { name: target.entry.name })} onClose={onClose}>
      <h2>{target.entry.name}</h2>
      {error ? (
        <p role="alert">{t("Could not measure it: {error}", { error })}</p>
      ) : !info ? (
        <p aria-busy="true">{t("Measuring…")}</p>
      ) : (
        <dl className="meta">
          {game && (
            <>
              <dt>{t("Game")}</dt>
              <dd>{game.name}</dd>
              <dt>{t("Title ID")}</dt>
              <dd>{game.titleId}</dd>
              {game.version && (
                <>
                  <dt>{t("Version")}</dt>
                  <dd>v{game.version}</dd>
                </>
              )}
            </>
          )}
          <dt>{t("Size")}</dt>
          <dd>{info.size === null ? t("unknown") : formatBytes(info.size)}</dd>
          {target.entry.folder && (
            <>
              <dt>{t("Files")}</dt>
              <dd>{info.files === null ? t("unknown") : info.files}</dd>
            </>
          )}
          {langs.languages.length > 0 && (
            <>
              <dt>{t("Languages")}</dt>
              {/* Every size is null when the walk couldn't read everything. */}
              <dd>{langs.languages[0].size === null ? t("unknown") : t(held.length ? "{n} declared" : "{n} declared, none in files of their own", { n: langs.languages.filter((l) => l.declared).length })}</dd>
              {held.map((l) => (
                <Fragment key={l.tag}>
                  <dt>{`${l.name} (${l.tag})${l.default ? t(", default") : ""}${l.declared ? "" : t(", not declared")}`}</dt>
                  <dd>{formatBytes(l.size!)}</dd>
                </Fragment>
              ))}
            </>
          )}
          {langs.shelf && (
            <>
              <dt>{t("Removed")}</dt>
              <dd>{langs.shelf.languages.map(named).join(", ")}</dd>
            </>
          )}
        </dl>
      )}
      {langs.shelf && <p>{t("Start the game once, then Confirm.")}</p>}
      {failed && <p role="alert">{failed}</p>}
      <div className="modal-buttons">
        {langs.shelf && (
          <>
            <button onClick={() => queue(restoreLanguages(target.path))}>{t("Put back")}</button>
            <button onClick={() => queue(confirmLanguages(target.path))}>{t("Confirm, frees {size}", { size: formatBytes(langs.shelf.size) })}</button>
          </>
        )}
        {removable && (
          <button onClick={() => setPicking(true)}>
            {t("Remove languages…")}
          </button>
        )}
        <button className="primary" onClick={onClose} autoFocus>
          {t("Close")}
        </button>
      </div>
    </Modal>
  );
}

type PromptProps = { title: string; label: string; initial: string; action: string; error: string | null; onSubmit: (name: string) => void; onClose: () => void };

/** Asks for a name: new folder, rename, or "copy as" after a clash. */
export function NamePrompt({ title, label, initial, action, error, onSubmit, onClose }: PromptProps) {
  const [name, setName] = useState(initial);
  return (
    <Modal label={title} onClose={onClose}>
      <h2>{title}</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) onSubmit(name.trim());
        }}
      >
        <label>
          {label} <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="modal-buttons">
          <button type="button" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button type="submit" className="primary" disabled={!name.trim()}>
            {action}
          </button>
        </div>
      </form>
    </Modal>
  );
}

type ClashProps = { name: string; suggestion: string; error: string | null; onReplace: () => void; onKeep: () => void; onClose: () => void };

/** An upload or restore whose name is taken (#265). Replace swaps the new one in only once it's complete, Keep both
 * sends it as `suggestion`. */
export function UploadClash({ name, suggestion, error, onReplace, onKeep, onClose }: ClashProps) {
  return (
    <Modal label={t("{name} is already there", { name })} onClose={onClose}>
      <h2>{t("{name} is already there", { name })}</h2>
      <p className="warning-text">{t("Replace swaps the new one in once it's all there, so it needs room for both until then.")}</p>
      {error && <p role="alert">{error}</p>}
      <div className="modal-buttons">
        <button onClick={onClose} autoFocus>
          {t("Cancel")}
        </button>
        <button onClick={onKeep}>{t("Keep both as {name}", { name: suggestion })}</button>
        <button className="danger solid" onClick={onReplace}>
          {t("Replace")}
        </button>
      </div>
    </Modal>
  );
}

type ConfirmProps = { name: string; path: string; folder: boolean; size: string | null; lastCopy?: boolean; error: string | null; onConfirm: () => void; onClose: () => void };

/** Names exactly what goes before anything is deleted. */
export function ConfirmDelete({ name, path, folder, size, lastCopy, error, onConfirm, onClose }: ConfirmProps) {
  return (
    <Modal label={t("Delete {name}", { name })} onClose={onClose}>
      <h2>{t("Delete {name}?", { name })}</h2>
      <p className="warning-text">
        {folder
          ? t(size ? "This folder and everything inside it ({size}) will be deleted for good. There's no bin to restore it from." : "This folder and everything inside it will be deleted for good. There's no bin to restore it from.", { size: size ?? "" })
          : t(size ? "This file ({size}) will be deleted for good. There's no bin to restore it from." : "This file will be deleted for good. There's no bin to restore it from.", { size: size ?? "" })}
      </p>
      <p className="now">{path}</p>
      <LoaderWarning path={path} lastCopy={lastCopy} />
      {error && <p role="alert">{error}</p>}
      <div className="modal-buttons">
        <button onClick={onClose} autoFocus>
          {t("Keep it")}
        </button>
        <button className="danger solid" onClick={onConfirm}>
          <Trash2 aria-hidden="true" />
          {t("Delete")}
        </button>
      </div>
    </Modal>
  );
}
