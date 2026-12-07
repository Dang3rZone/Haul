import { useRef, useState } from "react";
import { Upload, X } from "lucide-react";
import { ApiError, tarFolder, uploadFile, type Drive } from "./api";
import { formatBytes } from "./format";
import { useClose } from "./close";
import { Destination, placeLabel } from "./MoveDialog";

type Picked = { file: File; name: string; tar: boolean };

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
  const picker = useRef<HTMLInputElement>(null);

  useClose(onClose);

  async function pick(file: File) {
    const tar = /\.tar$/i.test(file.name);
    const name = tar ? await tarFolder(file) : file.name;

    setPicked(name ? { file, name, tar } : null);
    setError(name ? null : `${file.name} isn't a tar Haul can restore.`);
  }

  async function send(drive: Drive, root: string) {
    let started = false;

    if (!picked) return;
    setError(null);
    try {
      await uploadFile(root, picked.file, picked.name, () => {
        started = true;
        onStart();
      }, picked.tar);
    } catch (e) {
      // Once the data is on its way, the dock says how the restore ended.
      if (started) return;
      if (e instanceof ApiError && e.body.error === "exists") setError(`${picked.name} is already in ${placeLabel(drive, root)}.`);
      else if (e instanceof ApiError && e.body.error === "not enough space") setError(`Not enough space: needs ${formatBytes(e.body.need ?? 0)}, ${formatBytes(e.body.free ?? 0)} free.`);
      else setError((e as Error).message);
    } finally {
      if (started) onEnd();
    }
  }

  return (
    <div className="backdrop" onClick={onClose} data-testid="backdrop">
      <aside className="sheet" role="dialog" aria-modal="true" aria-label="Restore" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <div>
            <p className="eyebrow">Restore</p>
            <h2>{picked ? picked.name : "A game from this device"}</h2>
            {picked && <p className="now">From {picked.file.name}</p>}
          </div>
          <button className="icon" onClick={onClose} aria-label="Close">
            <X aria-hidden="true" />
          </button>
        </header>
        <button className="primary" onClick={() => picker.current?.click()}>
          {picked ? "Pick another file" : "Pick a file"}
          <Upload aria-hidden="true" />
        </button>
        <input
          ref={picker}
          type="file"
          hidden
          aria-label="File to restore"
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
                <span>{formatBytes(drive.free)} free</span>
              </h3>
              <ul className="places">
                {drive.roots.map((root) => (
                  <Destination key={root} drive={drive} root={root} size={picked.file.size} onPick={() => send(drive, root)} />
                ))}
              </ul>
            </section>
          ))}
        {error && <p role="alert">{error}</p>}
      </aside>
    </div>
  );
}
