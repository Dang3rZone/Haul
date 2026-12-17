import { useState } from "react";
import { installPackage, type Game } from "./api";
import { Modal } from "./FileActions";
import { formatBytes } from "./format";
import { t } from "./i18n";

type ConfirmProps = { pkg: Game; onQueued: () => void; onClose: () => void };

/** Says what an install needs before it starts (#250). The console's install location picks the drive and Haul
 * can't read it, so the server asks for the package's size on Internal or the M.2, with 3 GB left on Internal. */
export function ConfirmInstall({ pkg, onQueued, onClose }: ConfirmProps) {
  const [error, setError] = useState<string | null>(null);
  const install = () => installPackage(pkg.path).then(onQueued, (e: Error) => setError(e.message));
  return (
    <Modal label={t("Install {name}", { name: pkg.name })} onClose={onClose}>
      <h2>{t("Install {name}?", { name: pkg.name })}</h2>
      {/* A .pkg is a file, so its listing always carries its size. */}
      <p className="warning-text">
        {t("Needs {size} on Internal or the M.2 SSD, whichever the console's install location picks, with 3 GB left on Internal.", { size: formatBytes(pkg.size!) })}
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="modal-buttons">
        <button onClick={onClose}>{t("Cancel")}</button>
        <button className="primary" onClick={install} autoFocus>
          {t("Install")}
        </button>
      </div>
    </Modal>
  );
}

type AfterProps = { pkg: Game; onHaul?: () => void; onDelete: () => void; onClose: () => void };

/** Once a console drive's .pkg is installed: a loader that can see it may launch its copy instead of the install,
 * so Haul offers to move it to the library or delete it. Haul never touches the loader's own settings or folders. */
export function AfterInstall({ pkg, onHaul, onDelete, onClose }: AfterProps) {
  return (
    <Modal label={t("{name} is installed", { name: pkg.name })} onClose={onClose}>
      <h2>{t("{name} is installed", { name: pkg.name })}</h2>
      <p>{t("A loader that can see its .pkg may play that instead. Haul it to the library or delete it, so the install is what plays.")}</p>
      <div className="modal-buttons">
        <button onClick={onClose} autoFocus>
          {t("Keep .pkg")}
        </button>
        {onHaul && <button onClick={onHaul}>{t("Haul to library")}</button>}
        <button className="danger solid" onClick={onDelete}>
          {t("Delete .pkg")}
        </button>
      </div>
    </Modal>
  );
}
