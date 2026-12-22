import { useRef, useState } from "react";
import { Upload, X } from "lucide-react";
import { ApiError, tarFolder, uploadFile, type Drive } from "./api";
import { formatBytes } from "./format";
import { useClose, useDialogFocus } from "./close";
import { UploadClash } from "./FileActions";
import { Destination } from "./MoveDialog";
import { t } from "./i18n";
import { IconButton } from "./IconButton";

type Picked = { file: File; name: string; tar: boolean };
type Clash = { root: string; suggestion: string };

type Props = {
  drives: Drive[];
  /** Haul accepted the restore and the data is on its way: the dock follows it from here. */
  onStart: () => void;
  /** The page stopped sending, however the restore ended. */
  onEnd: () => void;
  onClose: () => void;
};

/** Restore a game from this device: a tar of a folder comes back as that folder, any other file as itself.
 * Closes on Esc, on a click outside it, or with the close button. */
export function RestoreDialog({ drives, onStart, onEnd, onClose }: Props) {
  const [picked, setPicked] = useState<Picked | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clash, setClash] = useState<Clash | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const box = useRef<HTMLElement>(null);
  useClose(onClose);
  useDialogFocus(box);

  async function pick(file: File) {
    const tar = /\.tar$/i.test(file.name);
    const name = tar ? await tarFolder(file) : file.name;

    setPicked(name ? { file, name, tar } : null);
    setError(name ? null : t("{name} isn't a tar Haul can restore.", { name: file.name }));
  }

  /** Restores as `name`, replacing what has it with `replace`. A taken name asks Replace or Keep both. */
  async function send(root: string, name = picked?.name ?? "", replace = false) {
    let started = false;

    if (!picked) return;
    setError(null);
    setClash(null);
    try {
      await uploadFile(root, picked.file, name, () => {
        started = true;
        onStart();
      }, picked.tar, replace);
    } catch (e) {
      // Once the data is on its way, the dock says how the restore ended.
      if (started) return;
      if (e instanceof ApiError && e.body.error === "exists") setClash({ root, suggestion: e.body.suggestion ?? "" });
      else if (e instanceof ApiError && e.body.error === "not enough space") setError(t("Not enough space: needs {need}, {free} free.", { need: formatBytes(e.body.need ?? 0), free: formatBytes(e.body.free ?? 0) }));
      else setError((e as Error).message);
    } finally {
      if (started) onEnd();
    }
  }

  return (
    <div className="backdrop" onClick={onClose} data-testid="backdrop">
      <aside ref={box} className="sheet" role="dialog" aria-modal="true" aria-label={t("Restore")} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <div>
            <p className="eyebrow">{t("Restore")}</p>
            <h2>{picked ? picked.name : t("A game from this device")}</h2>
            {picked && <p className="now">{t("From {file}", { file: picked.file.name })}</p>}
          </div>
          <IconButton className="icon" onClick={onClose} label={t("Close")}>
            <X aria-hidden="true" />
          </IconButton>
        </header>
        <button className="primary" onClick={() => picker.current?.click()}>
          {picked ? t("Pick another file") : t("Pick a file")}
          <Upload aria-hidden="true" />
        </button>
        <input
          ref={picker}
          type="file"
          hidden
          aria-label={t("File to restore")}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) pick(file);
          }}
        />
        {picked &&
          drives.map((drive) => (
            <section key={drive.id} className="dest-drive" aria-label={drive.label}>
              <h3>
                {drive.label}
                <span>{t("{free} free", { free: formatBytes(drive.free) })}</span>
              </h3>
              <ul className="places">
                {drive.roots.map((root) => (
                  <Destination key={root} drive={drive} root={root} size={picked.file.size} onPick={() => send(root)} />
                ))}
              </ul>
            </section>
          ))}
        {error && <p role="alert">{error}</p>}
        {clash && picked && (
          <UploadClash
            name={picked.name}
            suggestion={clash.suggestion}
            error={null}
            onClose={() => setClash(null)}
            onKeep={() => send(clash.root, clash.suggestion)}
            onReplace={() => send(clash.root, picked.name, true)}
          />
        )}
      </aside>
    </div>
  );
}
